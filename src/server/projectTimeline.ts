/**
 * ホームの「時間軸」表示のための集約（GET /api/projects/timeline）。
 * 案件ごとの書き出し・文字起こし・取り込みの記録と、root の AI の作業記録を読むだけで、何も書かない。
 * サーバーを止めないよう fs/promises＋watchedFs で読み、応答しない媒体の案件は飛ばす。
 * 常駐の走査は持たない（画面が取りに来た時だけ読み、短い間は結果を使い回す）。
 */
import type { Dirent, Stats } from 'node:fs';
import { lstat, open, readdir, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { importBatchPhase, type ImportBatchState, type ImportItemPhase } from '../shared/importBatches';
import { volumeStalled, watchedFs } from './sequence/fsWatch';
import {
  TIMELINE_LOOKBACK_MS,
  type ProjectTimelineEntry,
  type ProjectTimelineResponse,
  type TimelineSegment,
  type TimelineState,
} from '../shared/projectTimeline';

/** 種類ごと・案件ごとに読む記録の上限（新しい順）。 */
export const TIMELINE_RECORDS_PER_KIND = 30;
const READ_LIMIT_MS = 5_000;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
export const TIMELINE_CACHE_MS = 10_000;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const time = (value: unknown): number | undefined => {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

async function quiet<T>(work: () => Promise<T>): Promise<T | null> {
  try { return await work(); } catch { return null; }
}
const statOf = (path: string) => quiet(() => watchedFs('lstat', path, () => lstat(path), { limitMs: READ_LIMIT_MS }));
const listOf = (path: string) => quiet(() => watchedFs('readdir', path, () => readdir(path, { withFileTypes: true }), { limitMs: READ_LIMIT_MS }));

/** 先頭から maximum バイトまで読む。実際に読んだ量が上限を超えたら null（読む間に大きくなったファイルも弾く）。 */
export async function readLimitedText(path: string, maximum: number): Promise<string | null> {
  const handle = await watchedFs('open', path, () => open(path, 'r'), { limitMs: READ_LIMIT_MS, dispose: (value) => value.close() });
  try {
    const buffer = Buffer.alloc(maximum + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await watchedFs('read', path, () => handle.read(buffer, total, buffer.length - total, null), { limitMs: READ_LIMIT_MS });
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maximum) return null;
    }
    return buffer.subarray(0, total).toString('utf8');
  } finally {
    await watchedFs('close', path, () => handle.close()).catch(() => undefined);
  }
}

async function readJson(path: string, info: Stats, maximum = MAX_RECORD_BYTES): Promise<unknown> {
  if (!info.isFile()) return null;
  return quiet(async () => {
    const text = await readLimitedText(path, maximum);
    return text === null ? null : JSON.parse(text) as unknown;
  });
}

interface Found { path: string; info: Stats }

/** フォルダの中の記録ファイル（新しい順・上限つき・期間内）。 */
async function recentFiles(entries: Dirent[] | null, folder: string, pick: (entry: Dirent) => string | null, since: number): Promise<Found[]> {
  if (!entries) return [];
  const found: Found[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const relative = pick(entry);
    if (!relative) continue;
    const path = join(folder, relative), info = await statOf(path);
    if (info && info.isFile() && !info.isSymbolicLink() && info.mtimeMs >= since) found.push({ path, info });
  }
  return found.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs).slice(0, TIMELINE_RECORDS_PER_KIND);
}

const jobState = (phase: unknown, done: string): TimelineState =>
  phase === done ? 'done' : phase === 'failed' ? 'failed' : phase === 'cancelled' ? 'cancelled' : 'running';

function finish(segment: Omit<TimelineSegment, 'end' | 'endFromFileTime'>, end: number | undefined, fileTime: number): TimelineSegment {
  if (segment.state === 'running') return { ...segment, end: null };
  return end !== undefined ? { ...segment, end } : { ...segment, end: Math.max(segment.start, fileTime), endFromFileTime: true };
}

async function exportSegments(project: string, since: number): Promise<TimelineSegment[]> {
  const folder = join(project, '.harness', 'exports');
  const files = await recentFiles(await listOf(folder), folder, (entry) => entry.isDirectory() ? join(entry.name, 'manifest.json') : null, since);
  const out: TimelineSegment[] = [];
  for (const { path, info } of files) {
    const status = record(record(record(await readJson(path, info))?.record)?.status);
    const start = time(status?.createdAt);
    if (!status || start === undefined) continue;
    const total = num(status.totalFrames), completed = num(status.completedFrames), size = record(status.outputResolution);
    const width = num(size?.width), height = num(size?.height);
    out.push(finish({
      kind: 'export', start, state: jobState(status.phase, 'complete'), lastWriteAt: info.mtimeMs,
      ...(total && completed !== undefined ? { progress: Math.min(1, completed / total) } : {}),
      ...(width && height ? { outputKey: `${width}x${height}` } : {}),
      ...(total ? { frames: total } : {}),
    }, time(status.finishedAt), info.mtimeMs));
  }
  return out;
}

async function transcriptionSegments(project: string, since: number): Promise<TimelineSegment[]> {
  const folder = join(project, '.harness', 'transcriptions');
  const files = await recentFiles(await listOf(folder), folder, (entry) => entry.isDirectory() ? join(entry.name, 'manifest.json') : null, since);
  const out: TimelineSegment[] = [];
  for (const { path, info } of files) {
    const status = record(record(await readJson(path, info))?.status);
    const start = time(status?.createdAt);
    if (!status || start === undefined) continue;
    const percent = num(status.percent);
    out.push(finish({
      kind: 'transcribe', start, state: jobState(status.phase, 'completed'), lastWriteAt: info.mtimeMs,
      ...(percent !== undefined ? { progress: Math.min(1, Math.max(0, percent / 100)) } : {}),
    }, undefined, info.mtimeMs));
  }
  return out;
}

/** 受け付け中の取り込みが利用者の判断を待っているか（素材選び・確定できなかった・準備が終わって確定待ち）。 */
function importWaitingFor(batch: Record<string, unknown>): string | undefined {
  if (batch.state !== 'open') return undefined;
  if (batch.refusal) return '取り込みを確定できませんでした。内容を確かめてください';
  const items = (Array.isArray(batch.items) ? batch.items : []).map(record)
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.phase === 'string')
    .map((item) => ({ phase: item.phase as ImportItemPhase }));
  const phase = importBatchPhase(batch.state as ImportBatchState, items);
  if (phase === 'deciding') return '取り込みする素材をあなたが選ぶのを待っています';
  if (phase === 'failed' || phase === 'partial') return '取り込めなかった素材があります。内容を確かめてください';
  if (phase === 'ready') return '取り込みの準備ができています。案件を開くと入ります';
  return undefined;
}

async function importSegments(project: string, since: number): Promise<TimelineSegment[]> {
  const folder = join(project, '.harness', 'imports');
  const files = await recentFiles(await listOf(folder), folder, (entry) => entry.isFile() && entry.name.endsWith('.json') ? entry.name : null, since);
  const out: TimelineSegment[] = [];
  for (const { path, info } of files) {
    const batch = record(await readJson(path, info));
    const start = time(batch?.createdAt);
    if (!batch || start === undefined) continue;
    const state: TimelineState = batch.state === 'confirmed' ? 'done'
      : batch.state === 'cancelled' ? (batch.refusal ? 'failed' : 'cancelled') : 'running';
    const waitingFor = state === 'running' ? importWaitingFor(batch) : undefined;
    out.push(finish({ kind: 'import', start, state, lastWriteAt: info.mtimeMs, ...(waitingFor ? { waitingFor } : {}) }, undefined, info.mtimeMs));
  }
  return out;
}

/** root の AI の作業記録（配置作業・編集操作）を案件ごとの帯へ。配置作業の受領の操作は配置作業の帯に含める。 */
async function aiSegments(root: string, since: number): Promise<Map<string, TimelineSegment[]>> {
  const out = new Map<string, TimelineSegment[]>();
  const path = join(root, '.sme-editor-operations.json'), info = await statOf(path);
  const journal = info ? record(await readJson(path, info, MAX_JOURNAL_BYTES)) : null;
  if (!journal) return out;
  const push = (projectId: string, segment: TimelineSegment) => {
    if ((segment.end ?? Number.POSITIVE_INFINITY) < since) return;
    const list = out.get(projectId);
    if (list) list.push(segment); else out.set(projectId, [segment]);
  };
  const operations = Array.isArray(journal.operations) ? journal.operations.map(record) : [];
  const workUpdates = new Map<string, number>();
  for (const operation of operations) {
    const request = record(operation?.request), projectId = request?.projectId, work = record(request?.work);
    const createdAt = num(operation?.createdAt), updatedAt = num(operation?.updatedAt);
    if (typeof projectId !== 'string' || createdAt === undefined || updatedAt === undefined) continue;
    if (work) {
      const key = `${projectId}\u0000${String(work.id)}`;
      workUpdates.set(key, Math.max(workUpdates.get(key) ?? 0, updatedAt));
      continue;
    }
    const phase = operation?.phase, reconciled = record(operation?.reconciliation) !== null;
    // 結果不明は確かめるまで完了にも失敗にも数えない（確認済みになったら完了）。
    const state: TimelineState = phase === 'saved' || (phase === 'unknown' && reconciled) ? 'done' : phase === 'unknown' ? 'unknown'
      : phase === 'failed' ? 'failed' : phase === 'cancelled' ? 'cancelled' : 'running';
    push(projectId, { kind: 'ai', start: createdAt, end: state === 'running' ? null : Math.max(createdAt, updatedAt), state,
      lastWriteAt: updatedAt, label: phase === 'unknown' ? (reconciled ? '編集操作（結果を確認済み）' : '編集操作（結果不明）') : '編集操作' });
  }
  const works = Array.isArray(journal.works) ? journal.works.map(record) : [];
  for (const work of works) {
    const projectId = work?.projectId, startedAt = num(work?.startedAt);
    if (typeof projectId !== 'string' || startedAt === undefined) continue;
    const completedAt = num(work?.completedAt), closed = record(work?.closed), closedAt = num(closed?.at);
    const state: TimelineState = completedAt !== undefined ? 'done' : closed ? (closed.status === 'failed' ? 'failed' : 'cancelled')
      : work?.dismissed ? 'cancelled' : 'running';
    const lastWriteAt = Math.max(startedAt, completedAt ?? 0, closedAt ?? 0, workUpdates.get(`${projectId}\u0000${String(work?.id)}`) ?? 0);
    push(projectId, { kind: 'ai', start: startedAt, end: state === 'running' ? null : completedAt ?? closedAt ?? lastWriteAt,
      state, lastWriteAt, label: '配置作業' });
  }
  return out;
}

/** root 直下の案件ごとに、期間内の時刻つきの記録を集める。 */
export async function readProjectTimeline(root: string, now = Date.now()): Promise<ProjectTimelineResponse> {
  const since = now - TIMELINE_LOOKBACK_MS;
  const entries = (await listOf(root)) ?? [];
  const ai = await aiSegments(root, since);
  const projects: ProjectTimelineEntry[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    // リンクの案件はリンク先の実パスで読む。待ちの記録が実際の媒体（外付け）に付くので、固まった外付けを root と取り違えて
    // 全案件を飛ばすことがない。readlink はリンク先の媒体に触らない。
    let project = join(root, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await quiet(() => watchedFs('lstat', project, () => readlink(project), { limitMs: READ_LIMIT_MS }));
      if (target === null) continue;
      project = resolve(root, target);
    }
    // 応答しない外付けの案件は飛ばす（他の案件と画面の更新を止めない）。
    if (volumeStalled(project, READ_LIMIT_MS)) continue;
    const harness = await statOf(join(project, '.harness'));
    const segments: TimelineSegment[] = [...(ai.get(entry.name) ?? [])];
    if (harness?.isDirectory()) {
      segments.push(...await exportSegments(project, since), ...await transcriptionSegments(project, since), ...await importSegments(project, since));
    }
    if (segments.length) projects.push({ id: entry.name, segments: segments.sort((a, b) => a.start - b.start) });
  }
  return { schemaVersion: 1, observedAt: now, since, projects };
}

const cache = new Map<string, { at: number; work: Promise<ProjectTimelineResponse> }>();
/** 同時の要求は 1 回の読み取りに相乗りし、短い間は結果を使い回す。 */
export function cachedProjectTimeline(root: string, now = Date.now()): Promise<ProjectTimelineResponse> {
  const hit = cache.get(root);
  if (hit && now - hit.at < TIMELINE_CACHE_MS) return hit.work;
  const work = readProjectTimeline(root, now);
  cache.set(root, { at: now, work });
  work.catch(() => { if (cache.get(root)?.work === work) cache.delete(root); });
  return work;
}
export const projectTimelineTesting = { clear: () => cache.clear() };
