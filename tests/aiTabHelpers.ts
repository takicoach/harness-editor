import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { AiHookEvent } from '../src/server/aiAgentState';
import type { AiFocusView } from '../src/shared/aiFocus';
import { shotDir } from './shotDir';

/** 撮影の置き場。AAA_UPDATE_EVIDENCE=1 の時だけ証拠として docs に書く（通常は .aaa-shots）。 */
export const AI_TAB_SHOTS = process.env['AAA_UPDATE_EVIDENCE'] === '1' ? join(import.meta.dirname, '..', 'docs/research/2026-10-08-ai-tab/shots') : shotDir('ai-tab');
export async function aiTabShot(page: Page, name: string): Promise<void> {
  mkdirSync(AI_TAB_SHOTS, { recursive: true });
  await page.screenshot({ path: join(AI_TAB_SHOTS, `${name}.png`) });
}
/** 新形式の案件を開いて AI タブを開く（偽の AI が起動するまで待つ）。 */
export async function openNativeAi(page: Page, projectId: string, theme: 'light' | 'dark' = 'light'): Promise<Locator> {
  await page.addInitScript(value => localStorage.setItem('sme-theme', value), theme);
  await page.goto(`/?project=${encodeURIComponent(projectId)}`);
  await page.getByRole('button', { name: /^AI に頼む$/ }).click();
  const term = page.getByTestId('claude-terminal');
  await expect(term).toContainText('FAKE-CLAUDE READY', { timeout: 15_000 });
  return term;
}
/** 偽の AI を終わらせて「再起動する」で起動し直す（前の spec が起動した AI を引き継がないため）。 */
export async function restartFakeAi(page: Page): Promise<Locator> {
  const term = page.getByTestId('claude-terminal');
  await term.click();
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter'); // 偽の AI の stdin は行単位（Enter まで届かない）
  await page.getByRole('button', { name: '再起動する' }).click();
  await expect(term).toContainText('FAKE-CLAUDE READY', { timeout: 15_000 });
  return term;
}
export async function aiFocusView(request: APIRequestContext): Promise<AiFocusView> {
  const response = await request.get('/api/ai/focus');
  expect(response.ok()).toBe(true);
  return await response.json() as AiFocusView;
}
interface CliCommandInfo { name: string; options: Array<{ name: string; type: string }>; json?: { into: string | null } }
/**
 * AI タブの端末の中の AI のふりをして harness-editor コマンドを打つ（POST /api/cli/<命令の語>）。
 * 合言葉は、今動いている偽の AI（tests/fixtures/fake-claude.mjs・fake-codex.mjs）が一時フォルダへ書いた物を、打つたびに読む（再起動で変わるため）。
 * call の args は、命令の引数（--名前 値）にある名前は文字に直して args へ、それ以外は命令の台帳の json.into に合わせて input へ入れる。
 * 案件に書き込む命令は依頼の番号（--request）が要る。3 つ目の引数で渡す（video apply の編集案の項目名 request と分けるため）。
 * 失敗は { isError: true, json: <error の中身（code・message・recovery…）> } で返す。
 */
export function aiCli(baseURL: string) {
  const file = join(tmpdir(), `harness-fake-ai-cli-${new URL(baseURL).port}.json`);
  const token = (): string => {
    try { return (JSON.parse(readFileSync(file, 'utf8')) as { token: string }).token; }
    catch { throw new Error(`偽の AI の合言葉がありません（${file}）。AI タブを開いて偽の AI が起動してから打ってください`); }
  };
  const post = async (name: string, body: { args?: Record<string, string>; input?: unknown }, check = false) => {
    const response = await fetch(new URL(`/api/cli/${name.split(' ').map(encodeURIComponent).join('/')}`, baseURL), {
      method: 'POST', body: JSON.stringify(body),
      // 命令の台帳を読むだけの要求は、AI が呼んだ事に数えない（サーバーの試し打ちと同じ印）。
      headers: { 'content-type': 'application/json', 'x-harness-editor-token': token(), ...(check ? { 'x-harness-editor-check': '1' } : {}) },
    });
    return { ok: response.ok, body: await response.json() as Record<string, any> };
  };
  let table: Promise<Map<string, CliCommandInfo>> | null = null;
  const commands = () => table ??= post('agent-context', {}, true).then(({ ok, body }) => {
    if (!ok) throw new Error(`命令の一覧を読めません: ${JSON.stringify(body)}`);
    return new Map((body.commands as CliCommandInfo[]).map(command => [command.name, command]));
  }).catch((error: unknown) => { table = null; throw error; });
  const call = async (name: string, values: Record<string, unknown> = {}, requestNumber?: string) => {
    const command = (await commands()).get(name);
    if (!command) throw new Error(`この命令はありません: ${name}`);
    const args: Record<string, string> = requestNumber === undefined ? {} : { request: requestNumber };
    let input: unknown;
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      // 依頼の番号は 3 つ目の引数だけで渡す（video apply では request は編集案の項目）。
      const option = key === 'request' ? undefined : command.options.find(item => item.name === key);
      if (option && (Array.isArray(value) ? ['list', 'numbers'].includes(option.type) : typeof value !== 'object' || value === null)) {
        args[key] = Array.isArray(value) ? value.join(',') : String(value);
      } else if (command.json?.into === key) input = value;
      else if (command.json && command.json.into === null) input = { ...(input as Record<string, unknown> | undefined), [key]: value };
      else throw new Error(`${key} は ${name} の引数にも --json にもありません`);
    }
    const { ok, body } = await post(name, { args, ...(input === undefined ? {} : { input }) });
    return ok ? { isError: false, json: body } : { isError: true, json: (body.error ?? body) as Record<string, any> };
  };
  return { call };
}
/** 偽の AI（tests/fixtures/fake-claude.mjs）が起動時に書いた合言葉で、hooks の知らせを送る（Claude Code の hooks の代わり）。応答の本文を返す。 */
export async function fakeAiHook(request: APIRequestContext, baseURL: string, event: AiHookEvent,
  payload: Record<string, string> = {}, extra: { pasted?: boolean } = {}): Promise<{ ok: boolean; phase: string | null; context?: string }> {
  const file = join(tmpdir(), `harness-fake-ai-hook-${new URL(baseURL).port}.json`);
  const { token } = JSON.parse(readFileSync(file, 'utf8')) as { token: string };
  // 絶対の URL で送る: baseURL を持たない呼び出し元（scripts の監査が自前で開いたブラウザ）からも使えるように。
  const response = await request.post(new URL('/api/ai/hooks', baseURL).href, { headers: { 'x-sme-ai-hook-token': token }, data: { event, payload, ...extra } });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as { ok: boolean; phase: string | null; context?: string };
}
/**
 * 端末に直接打った依頼の送信のフック（Claude Code の UserPromptSubmit。本物のフックはボタンの依頼の印が無い時に pasted: false を送る）を偽の AI の代わりに送り、
 * エディターが作った依頼の番号を返す（その時の主画面の案件の依頼）。
 */
export async function fakeAiPrompt(request: APIRequestContext, baseURL: string): Promise<string> {
  const { context } = await fakeAiHook(request, baseURL, 'UserPromptSubmit', {}, { pasted: false });
  const id = /依頼番号: (r-[0-9a-f]{8})/.exec(context ?? '')?.[1];
  if (!id) throw new Error(`依頼の番号が返りませんでした: ${context}`);
  return id;
}
