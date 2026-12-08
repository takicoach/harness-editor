/**
 * 「スリープさせない」（下端の帯の切替。依頼書 .sdd/orca-features の候補 1。Orca の同名の機能を参考にした）。
 *
 * モードは 3 つ: on（ずっと）・auto（書き出し・文字起こし・AI の作業中だけ。既定）・off。
 * Mac では `/usr/bin/caffeinate -i -s -w <このサーバーの pid>` を子として出し入れする。
 * -w を付けるので、サーバーが落ちても caffeinate は自分で終わり、眠れないまま残らない。
 * Mac 以外は対応しない（supported: false。帯は切替を出さない）。
 *
 * モードは HARNESS_USER_DIR（既定 ~/.harness-editor）の keep-awake.json に覚える。
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const KEEP_AWAKE_MODES = ['on', 'auto', 'off'] as const;
export type KeepAwakeMode = (typeof KEEP_AWAKE_MODES)[number];
export const DEFAULT_KEEP_AWAKE_MODE: KeepAwakeMode = 'auto';

export function isKeepAwakeMode(value: unknown): value is KeepAwakeMode {
  return typeof value === 'string' && (KEEP_AWAKE_MODES as readonly string[]).includes(value);
}

export interface KeepAwakeStatus {
  mode: KeepAwakeMode;
  /** 今、眠らないようにしているか。 */
  active: boolean;
  /** この機械で使えるか（Mac だけ。caffeinate が起動できなかった時も false）。 */
  supported: boolean;
}

type SpawnLike = (command: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'once'>;

export interface KeepAwakeDeps {
  platform?: NodeJS.Platform;
  pid?: number;
  spawn?: SpawnLike;
  /** 作業中か（auto の判定）。 */
  isBusy?: () => boolean;
  /** モードを覚えるファイル。 */
  file?: string;
  /** 作業中かを見直す間隔。 */
  intervalMs?: number;
  /** モードの書き込み（試験用の差し替え）。 */
  write?: (file: string, text: string) => Promise<void>;
}

export const CAFFEINATE = '/usr/bin/caffeinate';

/** 最後の知らせからこれより長く経った「作業中」は数えない（Stop の知らせを取りこぼしても眠れないままにしない）。 */
export const AI_WORKING_STALE_MS = 60 * 60 * 1000;

/** AI の端末の最後の出力の時刻（ptySession が出力のたびに知らせる）。 */
let aiOutputAt = 0;
export function noteAiOutput(now = Date.now()): void { aiOutputAt = now; }
export function lastAiOutputAt(): number { return aiOutputAt; }

/**
 * 「作業中だけ」で数える AI の作業。知らせ（hooks）が届いている AI の作業中だけ（aiAgentState の knownPhase と同じ考え方）。
 * Codex・Antigravity のように知らせの無い道具は、起動した時の印のまま「作業中」が続くので数えない。
 * Claude の知らせは送信・終了・確認の時だけなので、長い自走の間は知らせが途絶える。最後の知らせか端末の最後の出力の新しい方から
 * AI_WORKING_STALE_MS 以内なら作業中とみなす（出力が止まったまま Stop を取りこぼした時だけ外れる）。
 */
export function aiKnownWorking(snapshot: { hooks: boolean; lastEvent: unknown; phase: string; updatedAt: number } | null, now: number, outputAt = 0): boolean {
  if (!snapshot || !snapshot.hooks || snapshot.lastEvent === null || snapshot.phase !== 'working') return false;
  return now - Math.max(snapshot.updatedAt, outputAt) <= AI_WORKING_STALE_MS;
}

export function keepAwakeFile(): string {
  return join(process.env.HARNESS_USER_DIR ?? join(homedir(), '.harness-editor'), 'keep-awake.json');
}

export class KeepAwake {
  private mode: KeepAwakeMode = DEFAULT_KEEP_AWAKE_MODE;
  private child: Pick<ChildProcess, 'kill' | 'once'> | null = null;
  private failed = false;
  private holders = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private loaded: Promise<void> | null = null;
  private readonly busy: () => boolean;
  /** モードの書き込みを 1 本の列にする（素早い切り替えで古いモードが後から書かれないように）。 */
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly deps: KeepAwakeDeps = {}) {
    this.busy = deps.isBusy ?? (() => false);
  }


  private get supported(): boolean {
    return (this.deps.platform ?? process.platform) === 'darwin' && !this.failed;
  }

  /** 今、作業中か（auto の判定。試験とサーバーの配線の確かめ用）。 */
  isBusyNow(): boolean {
    try { return this.busy(); } catch { return false; }
  }

  status(): KeepAwakeStatus {
    return { mode: this.mode, active: this.child !== null, supported: this.supported };
  }

  /**
   * 見張りを始める。返す関数で手放す。Vite は新しいサーバーの準備を古いサーバーの終了より先に呼ぶので、
   * 持ち手を数え、最後の持ち手が手放した時だけ止める（古い方の終了で新しい方の caffeinate を消さない）。
   */
  hold(): () => void {
    this.holders += 1;
    if (!this.loaded) this.loaded = this.load();
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), this.deps.intervalMs ?? 5000);
      this.timer.unref?.();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holders -= 1;
      if (this.holders > 0) return;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.release();
    };
  }

  /** 覚えたモードを読む（読めない・壊れている時は既定のまま）。 */
  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.deps.file ?? keepAwakeFile(), 'utf8')) as { mode?: unknown };
      if (isKeepAwakeMode(saved.mode)) this.mode = saved.mode;
    } catch { /* 初回・壊れたファイルは既定 */ }
    this.tick();
  }

  async setMode(mode: KeepAwakeMode): Promise<KeepAwakeStatus> {
    await this.loaded;
    this.mode = mode;
    this.tick();
    const file = this.deps.file ?? keepAwakeFile();
    const write = this.deps.write ?? (async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); });
    this.saving = this.saving.then(() => write(file, `${JSON.stringify({ mode })}\n`)).catch(error => {
      console.warn('[sme] 「スリープさせない」の設定を保存できません:', error);
    });
    await this.saving;
    return this.status();
  }

  /** 今のモードと作業の有無から、caffeinate を出す・消す。 */
  tick(): void {
    if (this.holders === 0) return;
    let want = false;
    if (this.supported && this.mode === 'on') want = true;
    else if (this.supported && this.mode === 'auto') {
      want = this.isBusyNow();
    }
    if (want && !this.child) this.acquire();
    else if (!want && this.child) this.release();
  }

  private acquire(): void {
    const spawn = this.deps.spawn ?? ((command, args) => nodeSpawn(command, [...args], { stdio: 'ignore' }));
    let child: Pick<ChildProcess, 'kill' | 'once'>;
    try {
      child = spawn(CAFFEINATE, ['-i', '-s', '-w', String(this.deps.pid ?? process.pid)]);
    } catch {
      this.failed = true;
      return;
    }
    this.child = child;
    child.once('error', () => {
      if (this.child === child) this.child = null;
      this.failed = true;
    });
    child.once('exit', () => { if (this.child === child) this.child = null; });
  }

  private release(): void {
    const child = this.child;
    this.child = null;
    if (child) {
      try { child.kill(); } catch { /* もう終わっている */ }
    }
  }
}

