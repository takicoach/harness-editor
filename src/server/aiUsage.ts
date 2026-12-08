/**
 * AI の使用量（依頼書 .sdd/orca-features の候補 4。Orca の使用量の表示を参考にした）。
 *
 * 合鍵（ログインの資格情報）は読まない。手元に AI 自身が残す数字だけを使う:
 * - Claude: AI タブの Claude Code の状態行（statusLine）に Claude Code が渡す rate_limits（five_hour / seven_day の
 *   used_percentage と resets_at）。状態行のプログラム aiUsageStatusLine.mjs が /api/system/ai-usage へ送る
 *   （起動ごとの合言葉は hooks と同じ）。Claude が 1 回答えるまでは数字が無い。
 * - Codex: Codex が会話の記録（sessions/…/rollout-*.jsonl）に書く rate_limits（primary / secondary の used_percent・
 *   window_minutes・resets_at）。Harness の隔離した設定フォルダと ~/.codex の新しい記録の末尾だけを読む。
 * リセットの時刻を過ぎた数字は古いので出さない。
 */
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { watchedFs } from './sequence/fsWatch';
import { codexRuntimeDir } from './codexHome';

export interface UsageWindow {
  /** 例: '5時間'・'7日'。 */
  label: string;
  /** 使った割合（0〜100）。 */
  usedPercent: number;
  /** リセットの時刻（ISO）。 */
  resetsAt: string;
}
export interface ToolUsage { windows: UsageWindow[]; updatedAt: string }
export interface AiUsageStatus { claude?: ToolUsage; codex?: ToolUsage }

function toIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

function percent(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
}

/** 分の長さを「5時間」「7日」の言葉にする。 */
export function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}日`;
  if (minutes % 60 === 0) return `${minutes / 60}時間`;
  return `${minutes}分`;
}

/** Claude Code の状態行の rate_limits を読む。 */
export function parseClaudeRateLimits(value: unknown): UsageWindow[] {
  const limits = value as Record<string, { used_percentage?: unknown; resets_at?: unknown } | null | undefined> | null;
  if (!limits || typeof limits !== 'object') return [];
  const windows: UsageWindow[] = [];
  for (const [key, label] of [['five_hour', '5時間'], ['seven_day', '7日']] as const) {
    const entry = limits[key];
    const used = percent(entry?.used_percentage), resetsAt = toIso(entry?.resets_at);
    if (used !== null && resetsAt) windows.push({ label, usedPercent: used, resetsAt });
  }
  return windows;
}

/** Codex の記録の rate_limits を読む。 */
export function parseCodexRateLimits(value: unknown): UsageWindow[] {
  const limits = value as Record<string, { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null | undefined> | null;
  if (!limits || typeof limits !== 'object') return [];
  const windows: UsageWindow[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const entry = limits[key];
    const used = percent(entry?.used_percent), resetsAt = toIso(entry?.resets_at);
    const minutes = typeof entry?.window_minutes === 'number' && entry.window_minutes > 0 ? entry.window_minutes : null;
    if (used !== null && resetsAt && minutes) windows.push({ label: windowLabel(minutes), usedPercent: used, resetsAt });
  }
  return windows;
}

/** リセットの時刻を過ぎた窓を落とす。全部落ちたら null。 */
export function freshUsage(usage: ToolUsage | undefined, now: Date): ToolUsage | undefined {
  if (!usage) return undefined;
  const windows = usage.windows.filter(window => Date.parse(window.resetsAt) > now.getTime());
  return windows.length ? { ...usage, windows } : undefined;
}

const TAIL_BYTES = 256 * 1024;
/** 記録の 1 つのファイル操作を待つ上限（応答しない外付けに Codex の設定フォルダがあっても止まらない）。 */
const CODEX_FILE_LIMIT_MS = 3000;
/** Codex の記録を読み直す全体の上限。 */
export const CODEX_READ_LIMIT_MS = 10_000;

/** HARNESS_CODEX_SESSIONS（パス区切りの一覧。空なら読まない）で読む先を差し替える。未設定なら null（既定の場所）。 */
export function codexSessionDirsFromEnv(env: NodeJS.ProcessEnv): string[] | null {
  const value = env.HARNESS_CODEX_SESSIONS;
  if (value === undefined) return null;
  return value.split(delimiter).filter(Boolean);
}

/** 記録の末尾から、最後に rate_limits が入っている行を探す。 */
export async function lastCodexRateLimits(file: string): Promise<UsageWindow[]> {
  const handle = await watchedFs('open', file, () => open(file, 'r'), { limitMs: CODEX_FILE_LIMIT_MS, dispose: opened => opened.close() });
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]!;
      if (!line.includes('"rate_limits":{')) continue;
      try {
        const record = JSON.parse(line) as { payload?: { rate_limits?: unknown } };
        const windows = parseCodexRateLimits(record.payload?.rate_limits);
        if (windows.length) return windows;
      } catch { /* 途中で切れた先頭の行 */ }
    }
    return [];
  } finally {
    await handle.close();
  }
}

/** 遡る日付のフォルダの数。Codex は会話を始めた日のフォルダに書き続けるので、数日前に始めて今も続く会話も拾えるだけ遡る。 */
const ROLLOUT_DAY_FOLDERS = 31;
/** 調べる記録の上限（stat の回数を抑える）。 */
const ROLLOUT_FILE_CAP = 500;

/**
 * sessions/年/月/日/rollout-*.jsonl を、最後に書かれた順（mtime）に最大 limit 件。
 * フォルダの日付は会話を始めた日なので、新しい方から ROLLOUT_DAY_FOLDERS 日分のフォルダを全部見て mtime で並べる。
 */
export async function newestRollouts(sessionsDir: string, limit = 5): Promise<Array<{ file: string; mtimeMs: number }>> {
  const found: Array<{ file: string; mtimeMs: number }> = [];
  const names = async (dir: string) => { try { return (await watchedFs('readdir', dir, () => readdir(dir), { limitMs: CODEX_FILE_LIMIT_MS })).filter(name => /^\d+$/.test(name)).sort().reverse(); } catch { return []; } };
  const days: string[] = [];
  for (const year of (await names(sessionsDir)).slice(0, 2)) {
    for (const month of await names(join(sessionsDir, year))) {
      for (const day of await names(join(sessionsDir, year, month))) {
        days.push(join(sessionsDir, year, month, day));
        if (days.length >= ROLLOUT_DAY_FOLDERS) break;
      }
      if (days.length >= ROLLOUT_DAY_FOLDERS) break;
    }
    if (days.length >= ROLLOUT_DAY_FOLDERS) break;
  }
  let checked = 0;
  for (const dir of days) {
    let files: string[] = [];
    try { files = (await watchedFs('readdir', dir, () => readdir(dir), { limitMs: CODEX_FILE_LIMIT_MS })).filter(name => name.startsWith('rollout-') && name.endsWith('.jsonl')); } catch { continue; }
    for (const name of files) {
      if (checked++ >= ROLLOUT_FILE_CAP) break;
      try { const path = join(dir, name); found.push({ file: path, mtimeMs: (await watchedFs('stat', path, () => stat(path), { limitMs: CODEX_FILE_LIMIT_MS })).mtimeMs }); } catch { /* 消えた */ }
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

export interface AiUsageDeps {
  now?: () => Date;
  /** Codex の記録を探すフォルダ（sessions）。 */
  codexSessionDirs?: () => string[];
  /** Codex の記録を読み直す間隔。 */
  codexRefreshMs?: number;
  /** 読み直し全体の上限（戻らなければ諦めて、次の読み直しで改めて走る）。 */
  codexLimitMs?: number;
  listRollouts?: (dir: string) => Promise<Array<{ file: string; mtimeMs: number }>>;
  readRateLimits?: (file: string) => Promise<UsageWindow[]>;
}

export class AiUsageStore {
  private claude: ToolUsage | undefined;
  private codex: ToolUsage | undefined;
  private codexReadAt = 0;
  private codexReading: Promise<void> | null = null;

  constructor(private readonly deps: AiUsageDeps = {}) {}

  private now(): Date { return this.deps.now?.() ?? new Date(); }

  /** 状態行から届いた Claude の数字。窓が 1 つも読めなければ前のまま。 */
  receiveClaude(rateLimits: unknown): boolean {
    const windows = parseClaudeRateLimits(rateLimits);
    if (!windows.length) return false;
    this.claude = { windows, updatedAt: this.now().toISOString() };
    return true;
  }

  /** Codex の記録を読み直す（間隔より短ければ読まない）。 */
  async refreshCodex(): Promise<void> {
    const now = this.now().getTime();
    if (now - this.codexReadAt < (this.deps.codexRefreshMs ?? 60_000)) return;
    this.codexReadAt = now;
    if (this.codexReading) return this.codexReading;
    const work = (async () => {
      const dirs = this.deps.codexSessionDirs?.() ?? codexSessionDirsFromEnv(process.env) ?? [join(codexRuntimeDir(process.cwd()), 'sessions'), join(homedir(), '.codex', 'sessions')];
      const list = this.deps.listRollouts ?? newestRollouts, readLimits = this.deps.readRateLimits ?? lastCodexRateLimits;
      const files = (await Promise.all(dirs.map(dir => list(dir).catch(() => [])))).flat().sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const { file, mtimeMs } of files) {
        try {
          const windows = await readLimits(file);
          if (windows.length) { this.codex = { windows, updatedAt: new Date(mtimeMs).toISOString() }; return; }
        } catch { /* 読めない記録は飛ばす */ }
      }
    })();
    // 戻らない読み込みを待ち続けない（codexReading が残ると以後の読み直しが全部止まる）。
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, this.deps.codexLimitMs ?? CODEX_READ_LIMIT_MS); timer.unref?.(); });
    this.codexReading = Promise.race([work.catch(() => undefined), limit]).finally(() => { clearTimeout(timer); this.codexReading = null; });
    await this.codexReading;
  }

  current(): AiUsageStatus {
    const now = this.now();
    const claude = freshUsage(this.claude, now), codex = freshUsage(this.codex, now);
    return { ...(claude ? { claude } : {}), ...(codex ? { codex } : {}) };
  }
}

export const aiUsage = new AiUsageStore();
