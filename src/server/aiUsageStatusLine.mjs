// AI タブの Claude Code の状態行（statusLine）から呼ばれる（aiTools.ts の claudeStatusLineSettings）。
// 標準入力の JSON のうち rate_limits（5 時間・7 日の使用率とリセット時刻）だけをエディターの /api/system/ai-usage へ送り、
// 状態行には「5時間 34% · 7日 12%」を出す（数字が無ければ何も出さない）。会話の本文・作業フォルダなどは送らない。
// 必ず 0 で終わる。失敗・2 秒を超えた時も何も壊さない（状態行が空になるだけ）。合言葉と受け口は hooks と同じ環境変数で受け取る。
const hookUrl = process.env.SME_AI_HOOK_URL;
const token = process.env.SME_AI_HOOK_TOKEN;
const chunks = [];
setTimeout(() => process.exit(0), 2000).unref();
process.stdin.on('data', (chunk) => { if (chunks.length < 64) chunks.push(chunk); });
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => { void main().finally(() => process.exit(0)); });

function usageLine(limits) {
  const parts = [];
  for (const [key, label] of [['five_hour', '5時間'], ['seven_day', '7日']]) {
    const used = limits?.[key]?.used_percentage;
    if (typeof used === 'number' && Number.isFinite(used)) parts.push(`${label} ${Math.round(used)}%`);
  }
  return parts.join(' · ');
}

async function main() {
  let input = {};
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { input = {}; }
  const limits = input && typeof input.rate_limits === 'object' ? input.rate_limits : null;
  const line = usageLine(limits);
  if (line) await new Promise(resolve => process.stdout.write(`使用量 ${line}`, resolve));
  if (!limits || !hookUrl || !token) return;
  try {
    const target = new URL('/api/system/ai-usage', hookUrl);
    const response = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sme-ai-hook-token': token },
      body: JSON.stringify({ rate_limits: limits }), signal: AbortSignal.timeout(1500) });
    await response.body?.cancel();
  } catch { /* エディターが止まっていても状態行は壊さない */ }
}
