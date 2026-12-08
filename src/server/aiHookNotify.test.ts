// src/server/aiHookNotify.test.ts
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { aiHookScript } from './aiTools';

function runHook(event: string, input: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string }> {
  const child = spawn(process.execPath, [aiHookScript(), event], { env: { ...process.env, ...env } });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(input);
  return new Promise(resolve => child.on('close', code => resolve({ code, stdout })));
}

it('標準入力の JSON から状態に要る項目だけを合言葉つきで送り、何も出さずに 0 で終わる（プロンプトの本文は送らない）', async () => {
  const received: Array<{ token: unknown; body: unknown }> = [];
  const server = createServer((req, res) => {
    let text = ''; req.on('data', chunk => { text += chunk; });
    req.on('end', () => { received.push({ token: req.headers['x-sme-ai-hook-token'], body: JSON.parse(text) }); res.end('{}'); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const result = await runHook('Notification', JSON.stringify({ session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash', prompt: '秘密の本文' }), { SME_AI_HOOK_URL: `http://127.0.0.1:${port}/api/ai/hooks`, SME_AI_HOOK_TOKEN: 'secret-token' });
    expect(result).toEqual({ code: 0, stdout: '' });
    expect(received).toEqual([{ token: 'secret-token', body: { event: 'Notification',
      payload: { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } } }]);
  } finally { server.close(); }
});
it('エディターが止まっていても、合言葉が無くても 0 で終わる（AI を止めない）', async () => {
  expect(await runHook('Stop', '{}', { SME_AI_HOOK_URL: 'http://127.0.0.1:9/api/ai/hooks', SME_AI_HOOK_TOKEN: 't' })).toEqual({ code: 0, stdout: '' });
  expect(await runHook('Stop', '{}', { SME_AI_HOOK_URL: '', SME_AI_HOOK_TOKEN: '' })).toEqual({ code: 0, stdout: '' });
});

describe('送信のフック（UserPromptSubmit）: 依頼の番号を、その入力だけに付けて AI に渡す', () => {
  /** 受けた本文を残し、決めた応答を返す偽のエディター。delayMs だけ応答を遅らせる。 */
  async function editor(reply: (body: Record<string, unknown>) => unknown, delayMs = 0) {
    const received: Array<Record<string, unknown>> = [];
    const server = createServer((req, res) => {
      let text = ''; req.on('data', chunk => { text += chunk; });
      req.on('end', () => {
        const body = JSON.parse(text) as Record<string, unknown>; received.push(body);
        setTimeout(() => { if (!res.destroyed) res.end(JSON.stringify(reply(body))); }, delayMs);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    return { received, env: { SME_AI_HOOK_URL: `http://127.0.0.1:${port}/api/ai/hooks`, SME_AI_HOOK_TOKEN: 't' }, close: () => { server.closeAllConnections(); server.close(); } };
  }
  const input = (prompt: string) => JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt });

  it('端末に直接打った入力は pasted: false だけを送り（本文は送らない）、返った文を hookSpecificOutput の形で出す', async () => {
    const server = await editor(() => ({ ok: true, phase: 'working', context: '依頼番号: r-1a2b3c4d／案件: 講義 A' }));
    try {
      const result = await runHook('UserPromptSubmit', input('冒頭を詰めて'), server.env);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '依頼番号: r-1a2b3c4d／案件: 講義 A' } });
      expect(server.received).toEqual([{ event: 'UserPromptSubmit', payload: {}, pasted: false }]);
      expect(JSON.stringify(server.received)).not.toContain('冒頭を詰めて');
    } finally { server.close(); }
  });
  it('ボタンの依頼の印（「（依頼 #12）」）がある入力は pasted: true を送る。文が返らなければ何も出さない', async () => {
    const server = await editor(() => ({ ok: true, phase: 'working' }));
    try {
      const result = await runHook('UserPromptSubmit', input('【案件「講義」（ID: a）】スライド: 構成案を作って（依頼 #12）'), server.env);
      expect(result).toEqual({ code: 0, stdout: '' });
      expect(server.received).toEqual([{ event: 'UserPromptSubmit', payload: {}, pasted: true }]);
    } finally { server.close(); }
  });
  it('送信以外の知らせは、文が返っても何も出さない（許可の確認などを変えない）', async () => {
    const server = await editor(() => ({ ok: true, context: '出してはいけない' }));
    try {
      expect(await runHook('Stop', '{}', server.env)).toEqual({ code: 0, stdout: '' });
      expect(server.received).toEqual([{ event: 'Stop', payload: {} }]);
    } finally { server.close(); }
  });
  it('エディターが失敗を返した・壊れた応答の時は何も出さずに 0 で終わる（AI を止めない）', async () => {
    const broken = await editor(() => 'こわれた');
    try { expect(await runHook('UserPromptSubmit', input('x'), broken.env)).toEqual({ code: 0, stdout: '' }); } finally { broken.close(); }
  });
  it('エディターの応答が遅くても 3 秒ほどで打ち切り、何も出さずに 0 で終わる', async () => {
    const slow = await editor(() => ({ ok: true, context: '遅すぎる' }), 5000);
    try {
      const started = Date.now();
      expect(await runHook('UserPromptSubmit', input('x'), slow.env)).toEqual({ code: 0, stdout: '' });
      expect(Date.now() - started).toBeLessThan(4500);
    } finally { slow.close(); }
  }, 10_000);
  it('印の形は画面が貼る文（withRequestNumber）と同じ', async () => {
    const { REQUEST_NUMBER_MARK, withRequestNumber } = await import('../shared/agentPrompts');
    const script = readFileSync(aiHookScript(), 'utf8');
    expect(script).toContain(REQUEST_NUMBER_MARK.source);
    expect(REQUEST_NUMBER_MARK.test(withRequestNumber('直して', 'inst-3', { projectId: 'a', projectName: 'A' }))).toBe(true);
    expect(REQUEST_NUMBER_MARK.test('依頼 #3 の続き')).toBe(false);
  });
});
