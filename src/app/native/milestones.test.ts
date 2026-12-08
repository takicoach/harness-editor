/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { MILESTONES_KEY, dismissMilestones, markMilestone, milestoneForCommand, milestoneState } from './milestones';

afterEach(() => { localStorage.clear(); });

describe('はじめての手順の記録', () => {
  it('付けた手順を覚え、壊れた記録は空から始める', () => {
    markMilestone('open');
    markMilestone('export');
    expect(milestoneState()).toEqual({ done: { open: true, export: true }, dismissed: false });
    expect(JSON.parse(localStorage.getItem(MILESTONES_KEY)!)).toEqual({ v: 1, done: { open: true, export: true }, dismissed: false });
    localStorage.setItem(MILESTONES_KEY, '{oops');
    expect(milestoneState()).toEqual({ done: {}, dismissed: false });
  });

  it('「もう出さない」の後は付けない（書き込みを増やさない）', () => {
    dismissMilestones();
    markMilestone('cut');
    expect(milestoneState()).toEqual({ done: {}, dismissed: true });
  });
});

describe('命令から手順を決める', () => {
  const text = (id: string) => id === 'telop-1';
  it('切る命令', () => {
    for (const type of ['split', 'ripple-delete', 'delete', 'apply-silence-cut']) expect(milestoneForCommand({ type }, text)).toBe('cut');
  });
  it('文字の命令（文字のクリップを足す・直す時だけ）', () => {
    expect(milestoneForCommand({ type: 'insert', clips: [{ content: { kind: 'telop' } }] } as never, text)).toBe('text');
    expect(milestoneForCommand({ type: 'insert', clips: [{ content: { kind: 'video' } }] } as never, text)).toBeNull();
    expect(milestoneForCommand({ type: 'update-clip', clipId: 'telop-1' } as never, text)).toBe('text');
    expect(milestoneForCommand({ type: 'update-clip', clipId: 'video-1' } as never, text)).toBeNull();
    expect(milestoneForCommand({ type: 'fill-cut-captions' }, text)).toBe('text');
  });
  it('まとめた命令は中を見る。関係ない命令は何も付けない', () => {
    expect(milestoneForCommand({ type: 'batch', commands: [{ type: 'move' }, { type: 'split' }] } as never, text)).toBe('cut');
    expect(milestoneForCommand({ type: 'batch', commands: [{ type: 'update-clip', clipId: 'telop-1' }] } as never, text)).toBe('text');
    expect(milestoneForCommand({ type: 'move' }, text)).toBeNull();
    expect(milestoneForCommand({ type: 'undo' }, text)).toBeNull();
  });
});
