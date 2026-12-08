import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const script = fileURLToPath(new URL('./aiUsageStatusLine.mjs', import.meta.url));

function run(input: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string }> {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env } });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(input);
  return new Promise(resolve => child.on('close', code => resolve({ code, stdout })));
}

const limits = { five_hour: { used_percentage: 34.4, resets_at: 1796285866 }, seven_day: { used_percentage: 12, resets_at: 1796885866 } };

it('rate_limits だけを合言葉つきで送り、状態行に使用量を出して 0 で終わる（本文・フォルダは送らない）', async () => {
  const received: Array<{ path?: string; token: unknown; body: unknown }> = [];
  const server = createServer((req, res) => {
    let text = ''; req.on('data', chunk => { text += chunk; });
    req.on('end', () => { received.push({ path: req.url, token: req.headers['x-sme-ai-hook-token'], body: JSON.parse(text) }); res.end('{"ok":true}'); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const result = await run(JSON.stringify({ session_id: 's', cwd: '/secret/folder', model: { display_name: 'Opus' }, rate_limits: limits }),
      { SME_AI_HOOK_URL: `http://127.0.0.1:${port}/api/ai/hooks`, SME_AI_HOOK_TOKEN: 'secret-token' });
    expect(result).toEqual({ code: 0, stdout: '使用量 5時間 34% · 7日 12%' });
    expect(received).toEqual([{ path: '/api/system/ai-usage', token: 'secret-token', body: { rate_limits: limits } }]);
  } finally { server.close(); }
});

it('数字が無ければ何も出さず送らない。エディターが止まっていても 0 で終わる', async () => {
  expect(await run(JSON.stringify({ session_id: 's' }), { SME_AI_HOOK_URL: 'http://127.0.0.1:9/api/ai/hooks', SME_AI_HOOK_TOKEN: 't' })).toEqual({ code: 0, stdout: '' });
  expect(await run(JSON.stringify({ rate_limits: limits }), { SME_AI_HOOK_URL: 'http://127.0.0.1:9/api/ai/hooks', SME_AI_HOOK_TOKEN: 't' })).toEqual({ code: 0, stdout: '使用量 5時間 34% · 7日 12%' });
  expect(await run('not json', { SME_AI_HOOK_URL: '', SME_AI_HOOK_TOKEN: '' })).toEqual({ code: 0, stdout: '' });
});
