import { expect, test } from '@playwright/test';
import { removeTempProject } from './helpers';
import { aiCli, fakeAiPrompt, openNativeAi, restartFakeAi } from './aiTabHelpers';
import { createThumbnailProject } from './thumbnailHelpers';

const change = (projectId: string, editorSessionId: string) => ({ sessionId: editorSessionId, request: { schemaVersion: 1, projectId, operationId: `acceptance-${projectId}-${Date.now()}`,
  baseRevision: 'stale-revision', changes: [{ type: 'set_telop_text', elementId: 'caption', before: 'before', after: 'after', sourceFrameRange: { start: 0, end: 30 } }] } });
/** 依頼の照合（REQUEST_ で始まる断り）を通ったか。版が古いので別の理由で断られるが、照合の断りではない。 */
const passedRequestCheck = (result: { json: Record<string, unknown> }) => !String(result.json.code ?? '').startsWith('REQUEST_');

// 2026-11-17: 書き込みは「依頼 1 件の番号（--request）」で照合する（設計 3.1）。本物の Claude では送信のフックが番号を作って AI に渡す。
// 偽の AI は送信のフックを持たないので、端末に打った後に試験がフックの代わりの知らせ（fakeAiPrompt）を送る。
test('合格条件の仕組み: 打った依頼に番号が付き、案件を切り替えた後も頼んだ案件に書け、別の案件には書けない', async ({ page, context, request, baseURL }) => {
  const a = createThumbnailProject('e2e-ai-accept-a'), b = createThumbnailProject('e2e-ai-accept-b');
  const cli = aiCli(baseURL!);
  try {
    // 1. AI タブを開く → 最初の依頼は入らない。端末を開いた直後の試し打ちで「使える」になる。起動し直したので、前の依頼は閉じている。
    await openNativeAi(page, a.id);
    const term = await restartFakeAi(page);
    await expect(term).toContainText('FAKE-CLAUDE PROMPT なし', { timeout: 15_000 });
    expect((await term.textContent())?.match(/FAKE-CLAUDE PROMPT/g)?.length).toBe(1);
    await expect.poll(async () => (await (await request.get('/api/ai/presence')).json() as { connected: boolean }).connected, { timeout: 15_000 }).toBe(true);
    const before = (await cli.call('context')).json;
    expect(before).toMatchObject({ screen: { projectId: a.id, mode: 'video', target: { kind: 'video' } }, request: null, openRequests: [] });
    // 2. 「この動画の冒頭を詰めて」と打って Enter → 送信のフックが A（動画）の依頼の番号を作る。
    await term.click();
    await page.keyboard.type('この動画の冒頭を詰めて');
    await page.keyboard.press('Enter');
    const forA = await fakeAiPrompt(request, baseURL!);
    expect((await cli.call('context', {}, forA)).json.request).toMatchObject({ id: forA, projectId: a.id, mode: 'video' });
    const editorSessionId = before.screen.target.editorSessionId as string;
    // 3. A への書き込みは、A の番号で照合を通る。番号なしは断る。
    expect(passedRequestCheck(await cli.call('video apply', change(a.id, editorSessionId), forA))).toBe(true);
    expect((await cli.call('video apply', change(a.id, editorSessionId))).json.code).toBe('REQUEST_REQUIRED');
    // 4. サムネに切り替えた直後も、同じ案件なので書ける。
    await page.getByRole('group', { name: 'モード' }).getByRole('button', { name: 'サムネ', exact: true }).click();
    expect(passedRequestCheck(await cli.call('video apply', change(a.id, editorSessionId), forA))).toBe(true);
    // 5. 別の画面で B を開いて AI タブを開く（主画面が B に移る）。A の依頼の context は A のままで、利用者に確かめさせない。A の番号で B へは書けない。
    const second = await context.newPage();
    await openNativeAi(second, b.id);
    const switched = (await cli.call('context', {}, forA)).json;
    expect(switched).toMatchObject({ screen: { projectId: b.id }, request: { id: forA, projectId: a.id } });
    expect(switched.next).toContain('利用者に確かめる必要はありません');
    const crossed = await cli.call('video apply', change(b.id, 'any-session'), forA);
    expect(crossed).toMatchObject({ isError: true, json: { code: 'REQUEST_PROJECT_MISMATCH', recovery: { action: 'fix_request' } } });
    // 6. B の画面で頼む（Enter）と、B の依頼の番号ができる。A・B の両方に依頼がある間も、番号どおりの案件にだけ書ける。
    const secondTerm = second.getByTestId('claude-terminal');
    await secondTerm.click();
    await second.keyboard.type('冒頭を詰めて');
    await second.keyboard.press('Enter');
    const forB = await fakeAiPrompt(request, baseURL!);
    expect((await cli.call('context', {}, forB)).json.request).toMatchObject({ id: forB, projectId: b.id });
    expect(passedRequestCheck(await cli.call('video apply', change(b.id, 'any-session'), forB))).toBe(true);
    expect((await cli.call('video apply', change(b.id, 'any-session'), forA)).json.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(passedRequestCheck(await cli.call('video apply', change(a.id, editorSessionId), forA))).toBe(true);
    // 7. 終わりを知らせた依頼の番号では、もう書けない。
    expect((await cli.call('report', { id: forA, status: 'done', reply: '詰めました' })).json).toEqual({ ok: true });
    expect((await cli.call('video apply', change(a.id, editorSessionId), forA)).json.code).toBe('REQUEST_CLOSED');
    await second.close();
  } finally { await page.goto('about:blank'); removeTempProject(a.dir); removeTempProject(b.dir); }
});
