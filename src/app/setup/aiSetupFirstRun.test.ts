/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from '../../shared/aiSetup';
import { AI_SETUP_SEEN_KEY, aiSetupSeen, firstRunDecision, markAiSetupSeen } from './aiSetupFirstRun';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

const notReady: SetupStatus = { items: [], ready: false };
const ready: SetupStatus = { items: [], ready: true };
const base = { seen: false, enabled: true, status: notReady, statusFailed: false } as const;

describe('firstRunDecision（初回に「AI の準備」を出すか）', () => {
  it('記録済みなら、ほかが何でも skip（読めていなくても待たない）', () => {
    expect(firstRunDecision({ ...base, seen: true })).toBe('skip');
    expect(firstRunDecision({ seen: true, enabled: null, status: null, statusFailed: false })).toBe('skip');
    expect(firstRunDecision({ ...base, seen: true, status: ready })).toBe('skip');
  });
  it('設定をまだ読めていなければ pending', () => {
    expect(firstRunDecision({ ...base, enabled: null, status: null })).toBe('pending');
    expect(firstRunDecision({ ...base, enabled: null })).toBe('pending');
  });
  it('無効（aiSetupEnabled が false）なら skip（状態は見ない）', () => {
    expect(firstRunDecision({ ...base, enabled: false, status: null })).toBe('skip');
    expect(firstRunDecision({ ...base, enabled: false, status: ready })).toBe('skip');
  });
  it('有効で状態をまだ読めていなければ pending', () => {
    expect(firstRunDecision({ ...base, status: null })).toBe('pending');
  });
  it('状態を読めなかった時は skip（記録を付けない側。次の起動でもう一度判定する）', () => {
    expect(firstRunDecision({ ...base, status: null, statusFailed: true })).toBe('skip');
  });
  it('もう使える（ready）なら skip-ready（出さずに記録を付ける）', () => {
    expect(firstRunDecision({ ...base, status: ready })).toBe('skip-ready');
  });
  it('使えない（ready でない）なら show', () => {
    expect(firstRunDecision(base)).toBe('show');
  });
});

describe('「AI の準備」を見た記録', () => {
  it('未記録なら false。記録すると {"v":1,"seen":true} が残り、以後は true', () => {
    expect(AI_SETUP_SEEN_KEY).toBe('harness-ai-setup-seen-v1');
    expect(aiSetupSeen()).toBe(false);
    markAiSetupSeen();
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).toBe('{"v":1,"seen":true}');
    expect(aiSetupSeen()).toBe(true);
  });
  it('壊れた値でも、何か入っていれば見た扱い（中身は見ない）', () => {
    localStorage.setItem(AI_SETUP_SEEN_KEY, 'not-json{');
    expect(aiSetupSeen()).toBe(true);
  });
  it('保存先が投げる時は見た扱い（毎回出さない）で、書き込みの失敗も投げない', () => {
    const fail = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
    expect(aiSetupSeen()).toBe(true);
    expect(() => markAiSetupSeen()).not.toThrow();
  });
  it('チュートリアルの記録には触らない', () => {
    localStorage.setItem('harness-native-tutorial-done', 'keep');
    markAiSetupSeen();
    expect(localStorage.getItem('harness-native-tutorial-done')).toBe('keep');
  });
});
