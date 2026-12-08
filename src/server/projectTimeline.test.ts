import { mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const watchedPaths = vi.hoisted(() => [] as string[]);
vi.mock('./sequence/fsWatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sequence/fsWatch')>();
  return { ...actual, watchedFs: (operation: Parameters<typeof actual.watchedFs>[0], path: string, call: () => Promise<unknown>, options?: Parameters<typeof actual.watchedFs>[3]) => {
    watchedPaths.push(path);
    return actual.watchedFs(operation, path, call, options);
  } };
});
import { cachedProjectTimeline, projectTimelineTesting, readLimitedText, readProjectTimeline, TIMELINE_RECORDS_PER_KIND } from './projectTimeline';

const NOW = Date.parse('2026-11-29T03:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
let root: string;

function write(path: string, value: unknown, mtime = NOW) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
  utimesSync(path, mtime / 1000, mtime / 1000);
}
const exportStatus = (over: Record<string, unknown>) => ({ record: { version: 2, status: {
  id: 'x', phase: 'complete', completedFrames: 300, totalFrames: 300, createdAt: iso(NOW - 30 * MIN), finishedAt: iso(NOW - 20 * MIN),
  outputResolution: { width: 1920, height: 1080 }, ...over } }, hash: 'ignored' });

beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'timeline-'))); projectTimelineTesting.clear(); watchedPaths.length = 0; });
afterEach(() => { renameSync(root, `${root}-done`); });

describe('案件の時間軸の集約', () => {
  it('書き出し・文字起こし・取り込み・AI の作業を案件ごとの帯にする', async () => {
    const project = join(root, 'video-a');
    write(join(project, '.harness', 'exports', 'e1', 'manifest.json'), exportStatus({}));
    write(join(project, '.harness', 'exports', 'e2', 'manifest.json'),
      exportStatus({ phase: 'rendering', completedFrames: 150, finishedAt: undefined, createdAt: iso(NOW - 5 * MIN) }), NOW - MIN);
    write(join(project, '.harness', 'transcriptions', 't1', 'manifest.json'),
      { status: { phase: 'completed', createdAt: iso(NOW - 60 * MIN), percent: 100, assetName: '素材名は出さない' } }, NOW - 50 * MIN);
    write(join(project, '.harness', 'imports', 'b1.json'), { createdAt: iso(NOW - 90 * MIN), state: 'confirmed' }, NOW - 85 * MIN);
    write(join(root, '.sme-editor-operations.json'), { schemaVersion: 1, operations: [
      { request: { projectId: 'video-a' }, createdAt: NOW - 40 * MIN, updatedAt: NOW - 35 * MIN, phase: 'saved' },
      { request: { projectId: 'video-a', work: { id: 'w1' } }, createdAt: NOW - 14 * MIN, updatedAt: NOW - 12 * MIN, phase: 'saved' },
    ], works: [{ projectId: 'video-a', id: 'w1', startedAt: NOW - 15 * MIN, stages: [] }] });

    const result = await readProjectTimeline(root, NOW);
    expect(result.projects.map((entry) => entry.id)).toEqual(['video-a']);
    const segments = result.projects[0]!.segments;
    expect(JSON.stringify(segments)).not.toContain('素材名');
    expect(segments.map((segment) => `${segment.kind}:${segment.state}`)).toEqual(
      ['import:done', 'transcribe:done', 'ai:done', 'export:done', 'ai:running', 'export:running']);
    const done = segments.find((segment) => segment.kind === 'export' && segment.state === 'done')!;
    expect(done).toMatchObject({ start: NOW - 30 * MIN, end: NOW - 20 * MIN, outputKey: '1920x1080', frames: 300 });
    expect(done.endFromFileTime).toBeUndefined();
    expect(segments.find((segment) => segment.kind === 'export' && segment.state === 'running')).toMatchObject({ end: null, progress: 0.5 });
    expect(segments.find((segment) => segment.kind === 'transcribe')).toMatchObject({ end: NOW - 50 * MIN, endFromFileTime: true });
    // 配置作業の受領の操作は別の帯にせず、配置作業の最終更新に数える。
    expect(segments.find((segment) => segment.label === '配置作業')).toMatchObject({ state: 'running', lastWriteAt: NOW - 12 * MIN });
  });

  it('7 日より前の記録・壊れた記録・隠しフォルダは含めず、件数の上限を守る', async () => {
    const project = join(root, 'video-b');
    write(join(project, '.harness', 'exports', 'old', 'manifest.json'), exportStatus({}), NOW - 8 * 24 * 60 * MIN);
    mkdirSync(join(project, '.harness', 'exports', 'broken'), { recursive: true });
    writeFileSync(join(project, '.harness', 'exports', 'broken', 'manifest.json'), '{');
    write(join(root, '.hidden', '.harness', 'imports', 'b.json'), { createdAt: iso(NOW), state: 'open' });
    for (let index = 0; index < TIMELINE_RECORDS_PER_KIND + 5; index++) {
      write(join(project, '.harness', 'imports', `b${index}.json`), { createdAt: iso(NOW - index * MIN), state: 'open' }, NOW - index * MIN);
    }
    const result = await readProjectTimeline(root, NOW);
    expect(result.projects.map((entry) => entry.id)).toEqual(['video-b']);
    expect(result.projects[0]!.segments).toHaveLength(TIMELINE_RECORDS_PER_KIND);
    expect(result.projects[0]!.segments.every((segment) => segment.kind === 'import' && segment.state === 'running')).toBe(true);
  });

  it('記録の無い root では空、同時の要求は 1 回の読み取りに相乗り', async () => {
    expect((await readProjectTimeline(root, NOW)).projects).toEqual([]);
    const first = cachedProjectTimeline(root, NOW), second = cachedProjectTimeline(root, NOW + 1000);
    expect(second).toBe(first);
    expect(cachedProjectTimeline(root, NOW + 11_000)).not.toBe(first);
  });

  it('結果不明の AI 操作は「完了」にせず結果不明とし、確認済みなら完了', async () => {
    mkdirSync(join(root, 'video-u', '.harness'), { recursive: true });
    write(join(root, '.sme-editor-operations.json'), { schemaVersion: 1, operations: [
      { request: { projectId: 'video-u' }, createdAt: NOW - 40 * MIN, updatedAt: NOW - 35 * MIN, phase: 'unknown' },
      { request: { projectId: 'video-u' }, createdAt: NOW - 30 * MIN, updatedAt: NOW - 25 * MIN, phase: 'unknown', reconciliation: { reviewedAt: NOW - 20 * MIN } },
    ] });
    const segments = (await readProjectTimeline(root, NOW)).projects[0]!.segments;
    expect(segments.map((segment) => segment.state)).toEqual(['unknown', 'done']);
  });

  it('判断待ち・断られた取り込みは「あなたの判断待ち」の印を付け、準備中だけを実行中にする', async () => {
    const imports = join(root, 'video-i', '.harness', 'imports');
    write(join(imports, 'a.json'), { createdAt: iso(NOW - 30 * MIN), state: 'open', items: [{ phase: 'awaiting-decision' }] }, NOW - 29 * MIN);
    write(join(imports, 'b.json'), { createdAt: iso(NOW - 20 * MIN), state: 'open', items: [{ phase: 'ready' }], refusal: { code: 'x', message: 'm' } }, NOW - 19 * MIN);
    write(join(imports, 'c.json'), { createdAt: iso(NOW - 10 * MIN), state: 'open', items: [{ phase: 'copying' }] }, NOW - MIN);
    const segments = (await readProjectTimeline(root, NOW)).projects[0]!.segments;
    expect(segments.map((segment) => [segment.state, segment.waitingFor ?? null])).toEqual([
      ['running', '取り込みする素材をあなたが選ぶのを待っています'],
      ['running', '取り込みを確定できませんでした。内容を確かめてください'],
      ['running', null],
    ]);
  });

  it('外付けなどへのリンクの案件は、リンク先の実パスで読む（固まった媒体を root と取り違えない）', async () => {
    const target = realpathSync(mkdtempSync(join(tmpdir(), 'timeline-target-')));
    write(join(target, '.harness', 'imports', 'a.json'), { createdAt: iso(NOW - 5 * MIN), state: 'confirmed' });
    symlinkSync(target, join(root, 'linked'));
    const result = await readProjectTimeline(root, NOW);
    expect(result.projects.map((entry) => entry.id)).toEqual(['linked']);
    const linkedReads = watchedPaths.filter((path) => path.includes('.harness'));
    expect(linkedReads.length).toBeGreaterThan(0);
    expect(linkedReads.every((path) => path.startsWith(target))).toBe(true);
    renameSync(target, `${target}-done`);
  });

  it('大きさの上限は実際に読んだ量で判定する', async () => {
    const file = join(root, 'big.json');
    writeFileSync(file, 'x'.repeat(2048));
    expect(await readLimitedText(file, 4096)).toHaveLength(2048);
    expect(await readLimitedText(file, 1024)).toBeNull();
  });
});

