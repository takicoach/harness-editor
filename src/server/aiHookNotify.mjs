// Claude Code の hooks から呼ばれる（aiTools.ts の claudeHookSettings）。標準入力の JSON から状態に要る項目だけを
// エディターの /api/ai/hooks へ送る。必ず 0 で終わる（0 以外の終わり方は AI の動作を止めることがあるため）。
// プロンプトの本文は送らない。送信のフック（UserPromptSubmit）だけは、本文にボタンの依頼の番号の印（「（依頼 #12）」）があるかを
// ここで見分けて、その真偽（pasted）だけを送る（設計 3.1）。印の無い入力（端末に直接打った依頼）には、エディターが依頼を作って
// 「依頼番号・案件・モード」の文を返すので、hookSpecificOutput.additionalContext の形で標準出力に出す（その入力だけに付いて AI に届く）。
// それ以外の知らせ（PermissionRequest など）では何も出さない（許可の確認はふだんどおり出る）。失敗・3 秒を超えた時も何も出さない。
const event = process.argv[2];
const url = process.env.SME_AI_HOOK_URL;
const token = process.env.SME_AI_HOOK_TOKEN;
// 画面が貼る依頼文の末尾の印（src/shared/agentPrompts.ts の REQUEST_NUMBER_MARK と同じ形。試験で照合する）。
const REQUEST_NUMBER_MARK = /（依頼 #\d+）/;
const chunks = [];
setTimeout(() => process.exit(0), 3000).unref();
process.stdin.on('data', (chunk) => { if (chunks.length < 64) chunks.push(chunk); });
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => { void send().finally(() => process.exit(0)); });

async function send() {
  if (!url || !token || !event) return;
  let input = {};
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { input = {}; }
  const pick = (key) => (typeof input[key] === 'string' ? input[key].slice(0, 200) : undefined);
  const payload = { notification_type: pick('notification_type'), message: pick('message'), source: pick('source') };
  const submit = event === 'UserPromptSubmit';
  // 本文が読めない時は印が無い扱い（依頼の番号を作る側）。番号は今の主画面の案件で作られ、AI はその番号でしか書けない。
  const pasted = submit ? REQUEST_NUMBER_MARK.test(typeof input.prompt === 'string' ? input.prompt : '') : undefined;
  let context;
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sme-ai-hook-token': token },
      body: JSON.stringify({ event, payload, ...(submit ? { pasted } : {}) }), signal: AbortSignal.timeout(2000) });
    if (submit && response.ok) {
      const body = await response.json();
      if (body && typeof body.context === 'string' && body.context !== '') context = body.context;
    } else await response.body?.cancel();
  } catch { /* エディターが止まっていても・応答が壊れていても AI は止めない */ }
  if (context === undefined) return;
  const text = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context.slice(0, 4000) } });
  // 書き終える前に終わると文が途切れるので、書き終わりを待ってから終わる。
  await new Promise(resolve => process.stdout.write(text, resolve));
}
