import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiAgentState } from './aiAgentState';
import { AI_WORKING_STALE_MS, noteAiOutput } from './keepAwake';
import { keepAwake, keepAwakeBusy } from './keepAwakeService';

afterEach(() => { aiAgentState.exited(); vi.useRealTimers(); });

/** サーバーが使う「スリープさせない」の作業中の判定（plugin.ts で配線しなくても、この 1 つが使われる）。 */
describe('サーバーの作業中の判定の配線', () => {
  it('知らせの無い AI（Codex・Antigravity）が起動しているだけでは作業中にしない', () => {
    aiAgentState.started('codex-session', true, false);
    noteAiOutput();
    expect(aiAgentState.current()?.phase).toBe('working');
    expect(keepAwakeBusy()).toBe(false);
  });

  it('知らせの届いた Claude の作業中は作業中にし、終われば外す', () => {
    aiAgentState.started('claude-session', false, true);
    aiAgentState.receive('claude-session', 'UserPromptSubmit', {});
    expect(keepAwakeBusy()).toBe(true);
    aiAgentState.receive('claude-session', 'Stop', {});
    expect(keepAwakeBusy()).toBe(false);
  });

  it('知らせが 1 時間以上途絶えても、端末の出力があれば作業中のまま（出力の時刻を判定に使う）', () => {
    aiAgentState.started('claude-session', false, true);
    aiAgentState.receive('claude-session', 'UserPromptSubmit', {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + AI_WORKING_STALE_MS + 60_000);
    expect(keepAwakeBusy()).toBe(false);
    noteAiOutput();
    expect(keepAwakeBusy()).toBe(true);
  });

  it('サーバーの keepAwake はこの判定を使う', () => {
    aiAgentState.started('claude-session', false, true);
    aiAgentState.receive('claude-session', 'UserPromptSubmit', {});
    expect(keepAwake.isBusyNow()).toBe(true);
    aiAgentState.started('codex-session', true, false);
    expect(keepAwake.isBusyNow()).toBe(false);
  });
});
