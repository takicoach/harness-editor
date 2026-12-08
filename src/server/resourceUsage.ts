/**
 * 資源の一覧（依頼書 .sdd/orca-features の候補 5。Orca のリソースマネージャーを参考にした）。
 *
 * Harness のサーバーと、その子・孫のプロセス（AI の端末・書き出し用ブラウザ・FFmpeg など）の CPU とメモリを種類ごとに束ね、
 * 案件の置き場の空き容量と並べて返す。読むだけで、止める操作は持たない（書き出しの途中で止めると作りかけが残るため）。
 * Mac と Linux の ps を使う。Windows は supported: false。
 */
import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { volumeStalled, watchedFs } from './sequence/fsWatch';

const execFileAsync = promisify(execFile);

export interface ProcessRow { pid: number; ppid: number; cpu: number; rssKb: number; command: string }
export type ResourceKind = 'server' | 'ai' | 'browser' | 'ffmpeg' | 'other';
export interface ResourceGroup { kind: ResourceKind; label: string; count: number; cpuPercent: number; memoryBytes: number }
export interface ResourceSnapshot {
  supported: boolean;
  groups: ResourceGroup[];
  total: { cpuPercent: number; memoryBytes: number };
  disk: { freeBytes: number; totalBytes: number } | null;
  takenAt: string;
}

const LABELS: Record<ResourceKind, string> = { server: 'Harness 本体', ai: 'AI の端末', browser: '書き出し・撮影のブラウザ', ffmpeg: '動画の変換（FFmpeg）', other: 'その他' };
const ORDER: ResourceKind[] = ['server', 'ai', 'browser', 'ffmpeg', 'other'];

/** `ps -axo pid=,ppid=,pcpu=,rss=,comm=` の出力を読む（コマンドには空白が入りうるので 5 列目以降をまとめる）。 */
export function parsePs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]), rssKb: Number(match[4]), command: match[5]! });
  }
  return rows;
}

/** root とその子孫だけを選ぶ。 */
export function descendants(rows: ProcessRow[], root: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const self = rows.find(row => row.pid === root);
  const result: ProcessRow[] = self ? [self] : [];
  const queue = [root];
  const seen = new Set(queue);
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      result.push(child);
      queue.push(child.pid);
    }
  }
  return result;
}

export function classify(row: ProcessRow, root: number): ResourceKind {
  if (row.pid === root) return 'server';
  const name = basename(row.command).toLowerCase();
  if (/^(claude|codex|agy)$/.test(name) || /\/(claude|codex|agy)(\s|$)/.test(row.command.toLowerCase())) return 'ai';
  if (/chrom(e|ium)|headless_shell|google chrome/.test(row.command.toLowerCase())) return 'browser';
  if (/^ff(mpeg|probe)$/.test(name)) return 'ffmpeg';
  return 'other';
}

export function summarize(rows: ProcessRow[], root: number): Pick<ResourceSnapshot, 'groups' | 'total'> {
  const groups = new Map<ResourceKind, ResourceGroup>();
  for (const row of descendants(rows, root)) {
    const kind = classify(row, root);
    const group = groups.get(kind) ?? { kind, label: LABELS[kind], count: 0, cpuPercent: 0, memoryBytes: 0 };
    group.count += 1;
    group.cpuPercent += row.cpu;
    group.memoryBytes += row.rssKb * 1024;
    groups.set(kind, group);
  }
  const sorted = ORDER.flatMap(kind => groups.get(kind) ?? []).map(group => ({ ...group, cpuPercent: Math.round(group.cpuPercent * 10) / 10 }));
  return {
    groups: sorted,
    total: { cpuPercent: Math.round(sorted.reduce((sum, group) => sum + group.cpuPercent, 0) * 10) / 10, memoryBytes: sorted.reduce((sum, group) => sum + group.memoryBytes, 0) },
  };
}

export interface ResourceDeps {
  platform?: NodeJS.Platform;
  pid?: number;
  listProcesses?: () => Promise<string>;
  diskOf?: (path: string) => Promise<{ freeBytes: number; totalBytes: number } | null>;
  now?: () => Date;
}

/** 空き容量を待つ上限。応答しない外付けに案件の置き場があっても、帯の問い合わせでサーバーの作業用スレッドを使い切らない。 */
export const DISK_LIMIT_MS = 3000;
type StatfsLike = (path: string) => Promise<{ bavail: number; bsize: number; blocks: number }>;

/**
 * 空き容量を測る。watchedFs の見張りつきで上限まで待ち、戻らなければ null。同じ媒体で戻らない問い合わせが残っている間は
 * 新しく問い合わせない（statfs は取り消せず、1 件ごとに作業用スレッドを 1 本ふさぐため。メモリ reference-match-blocks-server）。
 */
export async function readDisk(path: string, options: { statfs?: StatfsLike; limitMs?: number } = {}): Promise<{ freeBytes: number; totalBytes: number } | null> {
  const limitMs = options.limitMs ?? DISK_LIMIT_MS;
  if (volumeStalled(path, limitMs)) return null;
  try {
    const stats = await watchedFs('statfs', path, () => (options.statfs ?? statfs)(path), { limitMs });
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize };
  } catch { return null; }
}

/** 今の資源の様子を 1 回測る。diskPath は案件の置き場（空き容量を測る場所）。 */
export async function readResources(diskPath: string, deps: ResourceDeps = {}): Promise<ResourceSnapshot> {
  const platform = deps.platform ?? process.platform;
  const takenAt = (deps.now?.() ?? new Date()).toISOString();
  const disk = await (deps.diskOf ?? readDisk)(diskPath);
  if (platform === 'win32') return { supported: false, groups: [], total: { cpuPercent: 0, memoryBytes: 0 }, disk, takenAt };
  let text = '';
  try {
    text = await (deps.listProcesses ?? (async () => (await execFileAsync('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,comm='], { maxBuffer: 8 * 1024 * 1024, timeout: 5000 })).stdout))();
  } catch {
    return { supported: false, groups: [], total: { cpuPercent: 0, memoryBytes: 0 }, disk, takenAt };
  }
  return { supported: true, ...summarize(parsePs(text), deps.pid ?? process.pid), disk, takenAt };
}
