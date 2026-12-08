import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiUsageStore, codexSessionDirsFromEnv, freshUsage, lastCodexRateLimits, newestRollouts, parseClaudeRateLimits, parseCodexRateLimits, windowLabel } from './aiUsage';

const NOW = new Date('2026-11-28T00:00:00Z');
const inHours = (hours: number) => Math.floor(NOW.getTime() / 1000) + hours * 3600;

describe('数字の読み方', () => {
  it('Claude の状態行の rate_limits（秒の時刻・ISO の両方）', () => {
    expect(parseClaudeRateLimits({ five_hour: { used_percentage: 34.5, resets_at: inHours(2) }, seven_day: { used_percentage: 12, resets_at: '2026-12-01T00:00:00Z' } })).toEqual([
      { label: '5時間', usedPercent: 34.5, resetsAt: '2026-11-28T02:00:00.000Z' },
      { label: '7日', usedPercent: 12, resetsAt: '2026-12-01T00:00:00.000Z' },
    ]);
    expect(parseClaudeRateLimits({ five_hour: { used_percentage: 140, resets_at: inHours(1) } })[0]?.usedPercent).toBe(100);
    expect(parseClaudeRateLimits(null)).toEqual([]);
    expect(parseClaudeRateLimits({ five_hour: { used_percentage: 'x', resets_at: inHours(1) } })).toEqual([]);
  });

  it('本物の Claude Code 2.1.332 の形（2026-11-28 実測）: 契約によっては 7 日の窓だけで、時刻は秒。最初の 1 回は rate_limits が無い', () => {
    expect(parseClaudeRateLimits({ seven_day: { used_percentage: 64, resets_at: 1796014800 } })).toEqual([{ label: '7日', usedPercent: 64, resetsAt: '2026-11-30T05:00:00.000Z' }]);
    expect(parseClaudeRateLimits(undefined)).toEqual([]);
  });

  it('Codex の記録の rate_limits（窓の長さを言葉にする）', () => {
    expect(parseCodexRateLimits({ primary: { used_percent: 89, window_minutes: 10080, resets_at: inHours(24) }, secondary: { used_percent: 5, window_minutes: 300, resets_at: inHours(3) } })).toEqual([
      { label: '7日', usedPercent: 89, resetsAt: '2026-11-29T00:00:00.000Z' },
      { label: '5時間', usedPercent: 5, resetsAt: '2026-11-28T03:00:00.000Z' },
    ]);
    expect(parseCodexRateLimits({ primary: null, secondary: null })).toEqual([]);
    expect(windowLabel(90)).toBe('90分');
  });

  it('リセットを過ぎた窓は出さない', () => {
    const usage = { updatedAt: NOW.toISOString(), windows: [{ label: '5時間', usedPercent: 50, resetsAt: '2026-11-27T23:00:00.000Z' }, { label: '7日', usedPercent: 10, resetsAt: '2026-11-30T00:00:00.000Z' }] };
    expect(freshUsage(usage, NOW)?.windows.map(w => w.label)).toEqual(['7日']);
    expect(freshUsage({ ...usage, windows: [usage.windows[0]!] }, NOW)).toBeUndefined();
  });
});

describe('Codex の記録', () => {
  const line = (rateLimits: unknown) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: rateLimits } });

  it('末尾から、最後に数字の入った行を読む（null の行は飛ばす）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-usage-'));
    const file = join(dir, 'rollout-a.jsonl');
    writeFileSync(file, [line({ primary: { used_percent: 10, window_minutes: 300, resets_at: inHours(1) } }), line({ primary: { used_percent: 20, window_minutes: 300, resets_at: inHours(1) } }), line(null), ''].join('\n'));
    expect((await lastCodexRateLimits(file))[0]?.usedPercent).toBe(20);
  });

  it('新しい日付・新しい記録の順に探し、数字が出た所で止める', async () => {
    const sessions = mkdtempSync(join(tmpdir(), 'ai-usage-sessions-'));
    const day = (y: string, m: string, d: string) => { const p = join(sessions, y, m, d); mkdirSync(p, { recursive: true }); return p; };
    const old = join(day('2026', '11', '20'), 'rollout-old.jsonl');
    writeFileSync(old, line({ primary: { used_percent: 70, window_minutes: 10080, resets_at: inHours(48) } }));
    const empty = join(day('2026', '11', '27'), 'rollout-new.jsonl');
    writeFileSync(empty, line(null));
    utimesSync(old, new Date('2026-11-20'), new Date('2026-11-20'));
    expect((await newestRollouts(sessions)).map(entry => entry.file)).toEqual([empty, old]);
    const store = new AiUsageStore({ now: () => NOW, codexSessionDirs: () => [sessions, join(sessions, 'missing')] });
    await store.refreshCodex();
    expect(store.current().codex?.windows).toEqual([{ label: '7日', usedPercent: 70, resetsAt: '2026-11-30T00:00:00.000Z' }]);
  });
});

describe('長く続く会話の記録', () => {
  it('Codex は会話を始めた日のフォルダに書き続けるので、数日前のフォルダの記録でも新しく書かれていれば読む', async () => {
    const sessions = mkdtempSync(join(tmpdir(), 'ai-usage-long-'));
    const write = (day: string, name: string, used: number, when: string) => {
      const dir = join(sessions, '2026', '11', day); mkdirSync(dir, { recursive: true });
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify({ payload: { rate_limits: { primary: { used_percent: used, window_minutes: 10080, resets_at: inHours(48) } } } }));
      utimesSync(file, new Date(when), new Date(when));
      return file;
    };
    // 11/20 に始めて今も続く会話（いちばん新しく書かれた）と、その後に始めて終わった短い会話たち。
    const long = write('20', 'rollout-long.jsonl', 92, '2026-11-27T23:00:00Z');
    for (const day of ['24', '25', '26', '27']) write(day, `rollout-${day}.jsonl`, 80, `2026-11-${day}T01:00:00Z`);
    expect((await newestRollouts(sessions))[0]?.file).toBe(long);
    const store = new AiUsageStore({ now: () => NOW, codexSessionDirs: () => [sessions] });
    await store.refreshCodex();
    expect(store.current().codex?.windows[0]?.usedPercent).toBe(92);
  });
});

describe('AiUsageStore', () => {
  it('Claude の数字を受け取り、読めない知らせでは前のままにする', () => {
    const store = new AiUsageStore({ now: () => NOW, codexSessionDirs: () => [] });
    expect(store.receiveClaude({ five_hour: { used_percentage: 34, resets_at: inHours(2) } })).toBe(true);
    expect(store.receiveClaude({})).toBe(false);
    expect(store.current()).toEqual({ claude: { updatedAt: NOW.toISOString(), windows: [{ label: '5時間', usedPercent: 34, resetsAt: '2026-11-28T02:00:00.000Z' }] } });
  });

  it('Codex の記録は間隔より短ければ読み直さない', async () => {
    let calls = 0, now = NOW;
    const store = new AiUsageStore({ now: () => now, codexRefreshMs: 60_000, codexSessionDirs: () => { calls += 1; return []; } });
    await store.refreshCodex();
    await store.refreshCodex();
    expect(calls).toBe(1);
    now = new Date(NOW.getTime() + 61_000);
    await store.refreshCodex();
    expect(calls).toBe(2);
  });
});

describe('Codex の記録の読み込みの見張り', () => {
  it('読み込みが戻らなくても上限で諦め、次の読み直しは改めて走る', async () => {
    let now = NOW, calls = 0;
    const store = new AiUsageStore({ now: () => now, codexRefreshMs: 1000, codexLimitMs: 50, codexSessionDirs: () => ['/stuck'],
      listRollouts: async () => [{ file: '/stuck/rollout-a.jsonl', mtimeMs: 1 }],
      readRateLimits: () => { calls += 1; return new Promise<never>(() => undefined); } });
    const started = Date.now();
    await store.refreshCodex();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(store.current()).toEqual({});
    now = new Date(NOW.getTime() + 2000);
    await store.refreshCodex();
    expect(calls).toBe(2);
  });

  it('読む先は HARNESS_CODEX_SESSIONS で差し替えられる（空なら読まない。試験が開発機の記録を読まないように）', () => {
    expect(codexSessionDirsFromEnv({ HARNESS_CODEX_SESSIONS: '' })).toEqual([]);
    expect(codexSessionDirsFromEnv({ HARNESS_CODEX_SESSIONS: `/a${delimiter}/b` })).toEqual(['/a', '/b']);
    expect(codexSessionDirsFromEnv({})).toBeNull();
  });
});
