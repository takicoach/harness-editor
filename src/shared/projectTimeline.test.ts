import { describe, expect, it } from 'vitest';
import {
  AI_SILENT_MS, JOB_SILENT_MS, TIMELINE_LOOKBACK_MS, classifyRow, exportEstimate, formatDuration, rowReasons, segmentSilent,
  timeScale, timeTicks, typicalDuration, type ProjectTimelineEntry, type TimelineSegment,
} from './projectTimeline';

const NOW = Date.parse('2026-11-29T12:00:00+09:00');
const MIN = 60_000;
const seg = (over: Partial<TimelineSegment>): TimelineSegment =>
  ({ kind: 'export', start: NOW - 30 * MIN, end: NOW - 20 * MIN, state: 'done', lastWriteAt: NOW - 20 * MIN, ...over });
const doneExport = (minutes: number, frames: number, outputKey = '1920x1080') =>
  seg({ start: NOW - 300 * MIN, end: NOW - 300 * MIN + minutes * MIN, frames, outputKey });

describe('書き出しの見込み', () => {
  it('同じ大きさの過去 2 回以上の 1 コマあたりの中央値 × 全コマ − 経過', () => {
    const entries: ProjectTimelineEntry[] = [{ id: 'a', segments: [doneExport(10, 1000), doneExport(20, 1000), doneExport(30, 1000)] }];
    const running = seg({ state: 'running', end: null, start: NOW - 5 * MIN, frames: 1000, outputKey: '1920x1080' });
    const estimate = exportEstimate(running, entries, NOW)!;
    expect(estimate.samples).toBe(3);
    expect(estimate.remainingMs).toBe(15 * MIN);
    expect(estimate.overdue).toBe(false);
  });
  it('根拠が 1 回だけ・大きさ違いだけなら出さない', () => {
    const running = seg({ state: 'running', end: null, frames: 1000, outputKey: '1920x1080' });
    expect(exportEstimate(running, [{ id: 'a', segments: [doneExport(10, 1000)] }], NOW)).toBeNull();
    expect(exportEstimate(running, [{ id: 'a', segments: [doneExport(10, 1000, '1280x720'), doneExport(12, 1000, '1280x720')] }], NOW)).toBeNull();
  });
  it('経過が見込みを超えたら残り 0 と「過ぎた」', () => {
    const entries: ProjectTimelineEntry[] = [{ id: 'a', segments: [doneExport(10, 1000), doneExport(10, 1000)] }];
    const estimate = exportEstimate(seg({ state: 'running', end: null, start: NOW - 40 * MIN, frames: 1000, outputKey: '1920x1080' }), entries, NOW)!;
    expect(estimate).toMatchObject({ remainingMs: 0, overdue: true });
  });
});

describe('区分け', () => {
  const facts = { status: 'cut' };
  it('AI の変更が未確認・最新の書き出しが失敗なら確認待ち', () => {
    expect(classifyRow({ ...facts, humanReview: 'pending' }, [], NOW)).toBe('attention');
    expect(classifyRow(facts, [seg({ state: 'done', start: NOW - 90 * MIN }), seg({ state: 'failed' })], NOW)).toBe('attention');
  });
  it('失敗の後に成功した書き出しがあれば確認待ちにしない', () => {
    expect(rowReasons(facts, [seg({ state: 'failed', start: NOW - 90 * MIN }), seg({ state: 'done' })], NOW).attention).toEqual([]);
  });
  it('実行中なのに記録が更新されなければ止まっている', () => {
    const silent = seg({ state: 'running', end: null, lastWriteAt: NOW - JOB_SILENT_MS - 1 });
    expect(segmentSilent(silent, NOW)).toBe(true);
    expect(classifyRow(facts, [silent], NOW)).toBe('stalled');
    expect(segmentSilent(seg({ kind: 'ai', state: 'running', end: null, lastWriteAt: NOW - JOB_SILENT_MS - 1 }), NOW)).toBe(false);
    expect(segmentSilent(seg({ kind: 'ai', state: 'running', end: null, lastWriteAt: NOW - AI_SILENT_MS - 1 }), NOW)).toBe(true);
    expect(classifyRow({ ...facts, activityLabel: '作業', activityStale: true }, [], NOW)).toBe('stalled');
  });
  it('結果不明の AI 操作と、判断待ちの取り込みは確認待ち（止まっている扱いにしない）', () => {
    expect(classifyRow(facts, [seg({ kind: 'ai', state: 'unknown' })], NOW)).toBe('attention');
    const waiting = seg({ kind: 'import', state: 'running', end: null, lastWriteAt: NOW - JOB_SILENT_MS - 1, waitingFor: '選ぶのを待っています' });
    expect(segmentSilent(waiting, NOW)).toBe(false);
    expect(rowReasons(facts, [waiting], NOW)).toEqual({ attention: ['選ぶのを待っています'], stalled: [] });
    expect(typicalDuration('ai', [{ id: 'a', segments: [seg({ kind: 'ai', state: 'unknown' }), seg({ kind: 'ai', state: 'unknown' })] }])).toBeNull();
  });
  it('進行中・書き出し済み・最近・動きなし', () => {
    expect(classifyRow(facts, [seg({ state: 'running', end: null, lastWriteAt: NOW })], NOW)).toBe('running');
    expect(classifyRow({ ...facts, activityLabel: '作業' }, [], NOW)).toBe('running');
    expect(classifyRow({ status: 'rendered' }, [seg({})], NOW)).toBe('done');
    expect(classifyRow({ ...facts, lastEditedAt: NOW - MIN }, [], NOW)).toBe('recent');
    expect(classifyRow({ ...facts, lastEditedAt: NOW - TIMELINE_LOOKBACK_MS - MIN }, [], NOW)).toBe('idle');
  });
});

describe('普段・目盛り・表記', () => {
  it('普段は完了した同じ種類の中央値（2 回未満は出さない）', () => {
    expect(typicalDuration('export', [{ id: 'a', segments: [doneExport(10, 1)] }])).toBeNull();
    expect(typicalDuration('export', [{ id: 'a', segments: [doneExport(10, 1), doneExport(30, 1)] }])).toEqual({ ms: 20 * MIN, samples: 2 });
  });
  it('右端に今＋幅の 1/8 の余白、目盛りは 8 本以下', () => {
    const scale = timeScale(NOW, 8 * 60 * MIN);
    expect(scale.x(NOW)).toBeCloseTo(7 / 8);
    const ticks = timeTicks(scale.from, scale.to);
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.length).toBeLessThanOrEqual(9);
    expect(ticks.every((tick) => tick >= scale.from && tick <= scale.to)).toBe(true);
  });
  it('時間の表記', () => {
    expect(formatDuration(40_000)).toBe('40 秒');
    expect(formatDuration(65 * MIN)).toBe('1 時間 5 分');
    expect(formatDuration(3 * 24 * 60 * MIN)).toBe('3 日');
  });
});
