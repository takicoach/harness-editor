// 編集指示タイムライン（仕上げ）の通しの試験（設計「試験の方針」の e2e）。
// 偽の AI（tests/fixtures/fake-claude.mjs）は hooks を自分では送らないので、試験が fakeAiHook で Claude Code の hooks の代わりに知らせる。
// Enter の守り: 入力欄が「空」と言えるのは、入力待ちで利用者が送信した Enter の後に、合言葉の合った UserPromptSubmit が届いた時だけ。
// 起動の直後・最初の依頼で起動した直後は「空と言えない」ので、Enter は送らず貼るだけになる（2 本目の試験）。
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EDIT_NOTE_REQUEST_MESSAGES as M, type EditNoteRequestView } from '../src/shared/editNotes';
import type { InstructionRecord } from '../src/shared/types';
import { removeTempProject } from './helpers';
import { aiCli, aiFocusView, fakeAiHook, restartFakeAi } from './aiTabHelpers';
import { createNativeProject, disposeSamples, makeSampleDir, makeVideo, openNative, save, session, settled, storedDocument } from './native-edit-helpers';
import { shotDir } from './shotDir';

async function lastRecord(request: APIRequestContext, projectId: string): Promise<InstructionRecord | null> {
  const body = await (await request.get(`/api/events/sync?${new URLSearchParams({ id: projectId, ch: 'claude' })}`)).json() as { messages: Array<{ record?: InstructionRecord }> };
  return body.messages.map(message => message.record).filter((record): record is InstructionRecord => !!record).at(-1) ?? null;
}
async function requestView(request: APIRequestContext, projectId: string): Promise<EditNoteRequestView | null> {
  const response = await request.get(`/api/ai/edit-note-requests?${new URLSearchParams({ id: projectId })}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { request: EditNoteRequestView | null }).request;
}
const SHOTS = shotDir('edit-notes');
// 下線の移動などの途中を撮らない（モックと見比べるため、動きは終わった形で撮る）。
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), animations: 'disabled' });
const modeButton = (page: Page, name: '編集' | '仕上げ') => page.getByRole('group', { name: 'モード' }).getByRole('button', { name, exact: true });
const notesTab = (page: Page) => page.getByRole('tablist', { name: '右パネル' }).getByRole('tab', { name: /^指示/ });
const requestButton = (page: Page, open: number) => page.getByRole('button', { name: `✦ AI にまとめて依頼（未対応 ${open} 件）` });
const notesMessage = (page: Page) => page.locator('#native-panel-notes').getByRole('status');
// 右端の縦タブ（O7）は選んでいるタブ・開いている AI を押すと右欄を畳む。旧い横のタブ（選んでいる物を押しても何も起きない）と同じ結果になるよう、閉じている時だけ押す。
const openAiTab = async (page: Page) => {
  const button = page.getByRole('button', { name: /^AI に頼む$/ });
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
};
const openNotes = async (page: Page) => {
  const tab = notesTab(page);
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
};
const statuses = async (page: Page, id: string) => ((await session(page, id)).document.editNotes ?? []).map(note => note.status);
async function blur(page: Page): Promise<void> { await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); }
/** プレビューが描き終えたコマ。N（と「いま止めた位置に指示」）はこのコマで入力欄を開く（NativePreview の frame() は描き終えた絵に付く）。 */
const playhead = async (page: Page) => Number(await page.locator('iframe[data-native-preview]').getAttribute('data-native-frame'));
/**
 * 送った位置をプレビューが描き終えるまで待つ。決まった時間だけ待つと、通しの試験で負荷が高い回は描き終える前に N を押してしまい、
 * 指示が前に描けたコマ（0 など）に付く（2026-12-01 実測: 単体では緑、通しでは 30 コマのはずが 0）。
 */
async function settledAt(page: Page, frame: number): Promise<void> {
  await expect.poll(() => playhead(page), { timeout: 15_000 }).toBe(frame);
}
/** 10 コマずつ進めて frame に止め、描き終えてから N で入力欄を開き、Enter で足す。 */
async function noteHere(page: Page, steps: number, text: string, frame: number): Promise<void> {
  await blur(page);
  for (let i = 0; i < steps; i++) await page.keyboard.press('Shift+ArrowRight');
  await settledAt(page, frame); // N は止めた位置（描き終えたコマ）で開く
  await page.keyboard.press('n');
  const input = page.getByRole('textbox', { name: /^指示（/ });
  await expect(input).toBeFocused();
  await input.fill(text);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
}
/**
 * AI の端末がサーバーにつながるまで待つ（書き込みの接続になった直後にサーバーが送る、それまでの出力の再生が描かれた）。
 * 端末は見えている行しか DOM に描かないので、出力が多いと起動の「FAKE-CLAUDE READY」は見えない。
 */
async function terminalConnected(page: Page) {
  const term = page.getByTestId('claude-terminal');
  await expect(term).toHaveText(/\S/, { timeout: 15_000 });
  return term;
}
/**
 * 偽の AI を起動し直して終える（端末の出力を起動の直後に戻す）。後に走る spec の openNativeAi は「FAKE-CLAUDE READY」が端末の
 * 見える行にあることを前提にしていて、この spec の長い依頼文が残ると読めずに落ちる。
 */
async function leaveFreshAi(page: Page): Promise<void> {
  // 右端の縦タブの AI（O7）は開いている間も同じ名前。開いている時に押すと右欄を畳むので、閉じている時だけ押す。
  const open = page.getByRole('button', { name: /^AI に頼む$/ });
  if (await open.getAttribute('aria-expanded') !== 'true') await open.click();
  await terminalConnected(page);
  await restartFakeAi(page);
}
/** 利用者として AI の端末で 1 回送信する（文字＋Enter）。サーバーがその Enter を受け終えた（依頼した時点が新しくなった）のを確かめてから返す。 */
async function sendFromTerminal(page: Page, request: APIRequestContext, text: string): Promise<void> {
  const term = await terminalConnected(page);
  await term.click();
  await page.keyboard.type(text);
  await expect(term).toContainText(text);
  const before = (await aiFocusView(request)).request?.at ?? 0;
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await aiFocusView(request)).request?.at ?? 0).toBeGreaterThan(before);
}

test('仕上げで 3 件打ち、まとめて依頼すると入力欄が空と言える時だけ Enter まで届き、AI の対応済み・人の「済」・元に戻す・前のカットに付いて動く', async ({ page, request, baseURL }) => {
  test.setTimeout(240_000);
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'e2e-edit-notes', makeVideo(join(samples, 'main.mp4'), 6));
  const cli = aiCli(baseURL!);
  try {
    await openNative(page, project.id);
    await modeButton(page, '仕上げ').click();
    // 1. 3 件打つ → 帯と一覧に 3 件・保存したディスクの文書に 3 件
    await blur(page);
    await page.keyboard.press('Home');
    await noteHere(page, 3, '一つ目の指示', 30);
    await noteHere(page, 3, '二つ目の指示', 60);
    await noteHere(page, 6, '三つ目の指示', 120);
    const lane = page.locator('.native-edit-notes-lane');
    const list = page.getByRole('list', { name: '指示の一覧' });
    await expect(lane.locator('[data-edit-note-id]')).toHaveCount(3);
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await save(page);
    expect(storedDocument(project.dir).editNotes!.map(note => [note.frame, note.text, note.status, note.resolution]))
      .toEqual([[30, '一つ目の指示', 'open', 'exact'], [60, '二つ目の指示', 'open', 'exact'], [120, '三つ目の指示', 'open', 'exact']]);
    await expect(requestButton(page, 3)).toBeEnabled();
    await shot(page, '1-notes');

    // 1b. 書き始めた時点（N で入力欄を開いた直後）に、帯へ番号つきの仮の点が出る。Enter で同じ番号の通常の点になる。
    await blur(page);
    await page.keyboard.press('Home');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight'); // 40 コマ（一つ目と二つ目の間）
    await settledAt(page, 40);
    await page.keyboard.press('n');
    const draftInput = page.getByRole('textbox', { name: /^指示（/ });
    await expect(draftInput).toBeFocused();
    const marker = lane.locator('[data-edit-note-draft]');
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAttribute('data-number', '2');
    await expect(marker).toHaveAttribute('data-frame', '40');
    expect(await marker.getAttribute('data-display-frame')).toBe('40');
    await expect(lane.locator('[data-edit-note-id]')).toHaveText(['1', '3', '4']);
    await expect(page.locator('.native-edit-notes-draft .native-edit-note-number')).toHaveText('2');
    await shot(page, '5-draft-marker');
    await draftInput.fill('間の指示');
    await draftInput.press('Enter');
    await expect(marker).toHaveCount(0);
    await expect(lane.locator('[data-edit-note-id]')).toHaveText(['1', '2', '3', '4']);
    await expect(lane.locator('[data-edit-note-id]').nth(1)).toHaveAttribute('data-frame', '40');
    // 後続の手順は 3 件の前提なので、足した指示を消して戻す。
    await list.getByRole('listitem').nth(1).getByRole('button', { name: '削除' }).click();
    await expect(lane.locator('[data-edit-note-id]')).toHaveCount(3);

    // 1c. 書きかけのまま位置を動かして「いま止めた位置に指示」を押すと、Enter なしで前の文が前の位置に確定し、新しい仮の点が今の位置に出る。
    await blur(page);
    await page.keyboard.press('Home');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight'); // 40 コマ
    await settledAt(page, 40);
    await page.keyboard.press('n');
    const firstInput = page.getByRole('textbox', { name: /^指示（/ });
    await expect(firstInput).toBeFocused();
    await firstInput.fill('先に書いた文');
    await blur(page);
    await page.keyboard.press('Shift+ArrowRight'); // 50 コマへ（Enter は押さない）
    await settledAt(page, 50);
    await page.getByRole('button', { name: '● いま止めた位置に指示（N）' }).click();
    await expect(lane.locator('[data-edit-note-draft]')).toHaveAttribute('data-frame', '50');
    await expect(lane.locator('[data-edit-note-draft]')).toHaveAttribute('data-number', '3');
    await expect(lane.locator('[data-edit-note-id]')).toHaveText(['1', '2', '4', '5']);
    await expect(lane.locator('[data-edit-note-id]').nth(1)).toHaveAttribute('data-frame', '40');
    await expect(page.getByRole('textbox', { name: /^指示（/ })).toHaveValue('');
    await expect(list.getByRole('listitem').nth(1).locator('.native-edit-note-text')).toHaveText('先に書いた文');
    await shot(page, '6-auto-commit');
    await page.getByRole('textbox', { name: /^指示（/ }).press('Escape');
    await expect(lane.locator('[data-edit-note-draft]')).toHaveCount(0);
    await list.getByRole('listitem').nth(1).getByRole('button', { name: '削除' }).click();
    await expect(lane.locator('[data-edit-note-id]')).toHaveCount(3);

    // 1d. 左の「指示 ▶」でタイムラインを指示の一覧に切り替える。トラックの行が隠れて指示が文ごと並び、書きかけの文もそのまま出る。
    //     吹き出しを押すと、その指示が一覧でも選ばれる。もう一度押すと元のタイムラインに戻る。
    await page.locator('.native-edit-notes-toggle').click();
    const board = page.locator('.native-edit-notes-board');
    await expect(board.locator('[data-edit-note-id]')).toHaveText(['1一つ目の指示', '2二つ目の指示', '3三つ目の指示']);
    await expect(page.locator('.native-timeline .native-track')).toHaveCount(0);
    await blur(page);
    await page.keyboard.press('Home');
    for (let i = 0; i < 9; i++) await page.keyboard.press('Shift+ArrowRight'); // 90 コマ（二つ目と三つ目の間）
    await settledAt(page, 90);
    await page.keyboard.press('n');
    const boardInput = page.getByRole('textbox', { name: /^指示（/ });
    await expect(boardInput).toBeFocused();
    await boardInput.fill('BGM を少し下げて');
    await expect(board.locator('[data-edit-note-draft]')).toHaveText('3BGM を少し下げて');
    await expect(board.locator('[data-edit-note-id]')).toHaveText(['1一つ目の指示', '2二つ目の指示', '4三つ目の指示']);
    await board.locator('[data-edit-note-id]').nth(1).click();
    await expect(board.locator('[data-edit-note-id]').nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(list.getByRole('listitem').nth(1)).toHaveAttribute('aria-current', 'true');
    await shot(page, '7-notes-board');
    // 暗い見た目でも色が今のエディターに合っているかを撮って見る（data-theme が light 以外なら暗い色）。
    const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await shot(page, '7b-notes-board-dark');
    await page.evaluate(value => { if (value === null) delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = value; }, theme);
    await boardInput.press('Escape');
    await expect(board.locator('[data-edit-note-draft]')).toHaveCount(0);
    await page.locator('.native-edit-notes-toggle').click();
    await expect(board).toHaveCount(0);
    await expect(lane.locator('[data-edit-note-id]')).toHaveCount(3);
    await expect(page.locator('.native-timeline .native-track').first()).toBeVisible();

    // 2. AI が動いていない: 最初の依頼として起動する（Enter は送らない）→ 取り消すと open に戻る
    await openAiTab(page);
    const term = await terminalConnected(page);
    await term.click();
    await page.keyboard.type('exit');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: '再起動する' })).toBeVisible({ timeout: 15_000 });
    await openNotes(page);
    await requestButton(page, 3).click();
    await expect(term).toContainText('FAKE-CLAUDE PROMPT 編集指示', { timeout: 15_000 });
    expect(await statuses(page, project.id)).toEqual(['requested', 'requested', 'requested']);
    expect(await requestView(request, project.id)).toMatchObject({ state: 'launching', action: 'launched' });
    await expect(page.locator('.native-edit-notes-ai-status')).toHaveText('編集指示 3 件を直しています（0 / 3 済）');
    await openNotes(page);
    await page.getByRole('button', { name: '前の依頼を取り消す' }).click();
    await expect.poll(() => statuses(page, project.id)).toEqual(['open', 'open', 'open']);

    // 3. 許可の確認待ち: 保留して貼らない（Enter も送らない）→ 取り消す
    const launched = await lastRecord(request, project.id);
    await fakeAiHook(request, baseURL!, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    await requestButton(page, 3).click();
    await expect(notesMessage(page)).toHaveText(M.queuedPermission);
    expect(await requestView(request, project.id)).toMatchObject({ state: 'queued', action: 'queued', reason: 'permission' });
    expect((await lastRecord(request, project.id))?.id).toBe(launched?.id);
    await page.getByRole('button', { name: '前の依頼を取り消す' }).click();
    await expect.poll(() => statuses(page, project.id)).toEqual(['open', 'open', 'open']);

    // 4. 作業中: 保留し、Stop の後に依頼文と Enter が届く（依頼した時点がこの案件になる）。
    //    最初の依頼で起動した後は入力欄が「空と言えない」ので、先に利用者として 1 回送信し、偽の AI の UserPromptSubmit で「空」にする。
    await fakeAiHook(request, baseURL!, 'Stop'); // 許可に答え、AI が入力待ちに戻った
    await openAiTab(page);
    await sendFromTerminal(page, request, 'go-on');
    await fakeAiHook(request, baseURL!, 'UserPromptSubmit'); // 偽の AI が利用者の文を受けた（入力欄が空になり、作業中）
    await openNotes(page);
    await requestButton(page, 3).click();
    await expect(notesMessage(page)).toHaveText(M.queuedWorking);
    expect(await requestView(request, project.id)).toMatchObject({ state: 'queued', reason: 'working' });
    expect((await lastRecord(request, project.id))?.id).toBe(launched?.id);
    await fakeAiHook(request, baseURL!, 'Stop');
    await expect.poll(async () => { const record = await lastRecord(request, project.id); return record && record.id !== launched?.id ? record.status : null; },
      { timeout: 10_000 }).toBe('processing');
    expect(await requestView(request, project.id)).toMatchObject({ state: 'sent', action: 'submitted', reason: 'idle' });
    // 編集指示の依頼は受け箱の番号（inst-N）で依頼の台帳にも作られ、その番号の context はこの案件を返す。
    const instructionId = (await lastRecord(request, project.id))!.id;
    expect((await cli.call('context', {}, instructionId)).json.request).toMatchObject({ id: instructionId, projectId: project.id });
    await expect(notesMessage(page)).toHaveText(M.submitted);
    await expect(page.getByRole('button', { name: '依頼中（3 件）' })).toBeDisabled();
    await expect(lane.locator('[data-status="requested"]')).toHaveCount(3);
    await shot(page, '2-requested');
    await openAiTab(page);
    await expect(page.getByTestId('claude-terminal')).toContainText(/編\s*集\s*指\s*示\s*の\s*依\s*頼\s*enr-/);

    // 5. 偽の AI（この試験）が notes read で読み、video apply で編集と「対応済み」を同じ 1 回で記録する → 点が灰色・一覧が「AI 対応済み」
    const requestId = (await requestView(request, project.id))!.id;
    const read = (await cli.call('notes read', { requestId })).json as { notes: Array<{ id: string; number: number; frame: number; version: number; fixable: boolean }> };
    expect(read.notes.map(note => [note.number, note.frame, note.fixable])).toEqual([[1, 30, true], [2, 60, true], [3, 120, true]]);
    let ready: { sessionId: string; revision: string } | undefined;
    await expect.poll(async () => {
      const listed = (await cli.call('video read')).json as { sessions: Array<{ sessionId: string; projectId: string | null; status: string; revision: string | null; dirty: boolean }> };
      const found = listed.sessions.find(item => item.projectId === project.id && item.status === 'ready' && !item.dirty && item.revision);
      ready = found ? { sessionId: found.sessionId, revision: found.revision! } : undefined;
      return !!ready;
    }, { timeout: 30_000 }).toBe(true);
    const doc = (await session(page, project.id)).document, video = doc.clips.find(clip => clip.content.kind === 'video')!;
    const opacityBefore = video.visual?.opacity;
    const receipt = (await cli.call('video apply', { sessionId: ready!.sessionId, request: { schemaVersion: 1, projectId: project.id,
      operationId: `edit-notes-${Date.now()}`, baseRevision: ready!.revision, changes: [], sequence: { documentId: doc.id, commands: [
        { type: 'update-clip-visual', clipId: video.id, patch: { opacity: 0.9 } },
        ...read.notes.map(note => ({ type: 'set-edit-note-status', noteId: note.id, requestId, version: note.version, status: 'ai-done', summary: `${note.number} を直しました` })),
      ] } } }, `#${instructionId.replace('inst-', '')}`)).json as { runId: string };
    await expect.poll(async () => (await cli.call('video runs', { runId: receipt.runId })).json.phase, { timeout: 60_000 }).toBe('saved');
    await expect(lane.locator('[data-status="ai-done"]')).toHaveCount(3);
    await openNotes(page);
    await expect(list.getByText('AI 対応済み・要確認')).toHaveCount(3);
    await expect(list.getByText('AI: 3 を直しました')).toBeVisible();
    await expect.poll(async () => (await requestView(request, project.id))?.state).toBe('done');
    await expect(notesMessage(page)).toHaveText(M.done);
    await shot(page, '3-ai-done');
    // AI は最後に受け箱の依頼へ結果を返す（作業中の記録を残さない）。
    const instruction = (await lastRecord(request, project.id))!;
    expect((await cli.call('report', { id: `#${instruction.id.replace('inst-', '')}`, status: 'done', reply: '3 件を直しました' })).json).toEqual({ ok: true });

    // 6. 人が「済」→ 元に戻すと「対応済み」、もう 1 回で依頼中（黄）に戻り、AI の編集も戻る
    await list.getByRole('listitem').first().getByRole('button', { name: '済', exact: true }).click();
    await expect.poll(async () => (await statuses(page, project.id))[0]).toBe('confirmed');
    await expect(lane.locator('[data-status="confirmed"]')).toHaveCount(1);
    await settled(page, project.id);
    await blur(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await statuses(page, project.id))[0]).toBe('ai-done');
    await settled(page, project.id);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => statuses(page, project.id)).toEqual(['requested', 'requested', 'requested']);
    await expect(lane.locator('[data-status="requested"]')).toHaveCount(3);
    expect((await session(page, project.id)).document.clips.find(clip => clip.id === video.id)!.visual?.opacity).toBe(opacityBefore);

    // 7. 前の方をカットしても、後ろの点は中身に付いて動く（位置・本文・状態）。仕上げの表示ではカットの帯の分だけ右に描く
    const current = await session(page, project.id);
    const cut = await page.request.post(`/api/sequence/command?${new URLSearchParams({ id: project.id })}`, { data: { sessionId: current.sessionId,
      expectedRevision: current.document.revision, executionId: `e2e-cut-${Date.now()}`, command: { type: 'ripple-delete', startFrame: 0, endFrame: 15 } } });
    expect(cut.ok(), await cut.text()).toBe(true);
    await expect.poll(async () => ((await session(page, project.id)).document.editNotes ?? []).map(note => [note.frame, note.text, note.status, note.resolution]))
      .toEqual([[15, '一つ目の指示', 'requested', 'exact'], [45, '二つ目の指示', 'requested', 'exact'], [105, '三つ目の指示', 'requested', 'exact']]);
    await expect.poll(() => lane.locator('[data-edit-note-id]').evaluateAll(points => points.map(point => [(point as HTMLElement).dataset.frame, (point as HTMLElement).dataset.displayFrame])))
      .toEqual([['15', '30'], ['45', '60'], ['105', '120']]);

    // 7b. 指示が多い時: 上の欄（依頼と「指示を足す」）は固定され、一覧を下へ送ると上へ隠れ、上へ戻す・上端にマウスを寄せると出る
    for (let index = 0; index < 10; index += 1) {
      const now = await settled(page, project.id);
      const added = await page.request.post(`/api/sequence/command?${new URLSearchParams({ id: project.id })}`, { data: { sessionId: now.sessionId,
        expectedRevision: now.document.revision, executionId: `e2e-many-${index}-${Date.now()}`,
        command: { type: 'add-edit-note', text: `たくさんの指示 ${index + 1}`, frame: 110 + index * 5, at: new Date().toISOString() } } });
      expect(added.ok(), await added.text()).toBe(true);
    }
    await expect(list.getByRole('listitem')).toHaveCount(13);
    const scroller = page.locator('.native-edit-notes');
    const dock = page.locator('.native-edit-notes-dock');
    const dockBottom = async () => { const [box, outer] = [await dock.boundingBox(), await scroller.boundingBox()]; return Math.round(box!.y + box!.height - outer!.y); };
    expect(await scroller.evaluate(element => element.scrollHeight > element.clientHeight + 200)).toBe(true);
    await expect(dock).toHaveAttribute('data-dock', 'shown');
    await shot(page, '8-notes-dock-top');
    const listBox = (await list.boundingBox())!;
    await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 200);
    await page.mouse.wheel(0, 400);
    await expect(dock).toHaveAttribute('data-dock', 'hidden');
    await expect.poll(dockBottom).toBeLessThanOrEqual(0);
    await shot(page, '8b-notes-dock-hidden');
    await page.mouse.wheel(0, -60);
    await expect(dock).toHaveAttribute('data-dock', 'shown');
    await expect.poll(dockBottom).toBeGreaterThan(80);
    expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
    await shot(page, '8c-notes-dock-back');
    await page.mouse.wheel(0, 200);
    await expect(dock).toHaveAttribute('data-dock', 'hidden');
    const outer = (await scroller.boundingBox())!;
    await page.mouse.move(outer.x + outer.width / 2, outer.y + 6);
    await expect(dock).toHaveAttribute('data-dock', 'shown');
    await page.mouse.move(outer.x + outer.width / 2, outer.y + outer.height - 20);
    await expect(dock).toHaveAttribute('data-dock', 'hidden');

    // 8. 偽の知らせ（合言葉が違う）は断る
    expect((await request.post('/api/ai/hooks', { headers: { 'x-sme-ai-hook-token': '0'.repeat(64) }, data: { event: 'Stop', payload: {} } })).status()).toBe(403);
  } finally {
    await leaveFreshAi(page).catch(() => {});
    await page.goto('about:blank');
    removeTempProject(project.dir);
    disposeSamples(samples);
    // video apply が案件置き場に作る操作台帳（追跡外の残骸）を片付ける。
    rmSync(join(dirname(project.dir), '.sme-editor-operations.json'), { force: true });
  }
});

test('入力欄が空と言えない時（起動の直後）は Enter を送らず貼るだけ、端末に書きかけがあれば依頼を断る', async ({ page, request, baseURL }) => {
  test.setTimeout(180_000);
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'e2e-edit-notes-paste', makeVideo(join(samples, 'main.mp4'), 6));
  try {
    await openNative(page, project.id);
    // AI を起動し直す（前の試験の入力欄の記録を引き継がない）。起動の直後は、送信の知らせがまだ無いので入力欄が空と言えない。
    await openAiTab(page);
    await terminalConnected(page);
    await restartFakeAi(page);
    await fakeAiHook(request, baseURL!, 'Stop'); // 最初のあいさつを終えて入力待ち
    await modeButton(page, '仕上げ').click();
    await blur(page);
    await page.keyboard.press('Home');
    await noteHere(page, 3, '一つ目の指示', 30);
    await noteHere(page, 3, '二つ目の指示', 60);
    // 仕上げ以外のモードには「指示」タブを出さず、右の欄も空にしない。仕上げに戻ると「指示」タブを開ける。
    await modeButton(page, '編集').click();
    await expect(notesTab(page)).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: '右パネル' }).getByRole('tab', { selected: true })).toHaveCount(1);
    await modeButton(page, '仕上げ').click();
    await openNotes(page);

    // 1. 保存しないまま押す → 画面が保存してから依頼する。入力欄が空と言えないので貼るだけ（Enter を送らない）
    expect((await session(page, project.id)).dirty).toBe(true);
    await requestButton(page, 2).click();
    await expect(page.getByTestId('claude-terminal')).toContainText(/編\s*集\s*指\s*示\s*の\s*依\s*頼\s*enr-/);
    const pasted = (await requestView(request, project.id))!;
    expect(pasted).toMatchObject({ state: 'sent', action: 'pasted', reason: 'input-dirty', message: M.pastedUnsure });
    expect(storedDocument(project.dir).editNotes!.map(note => [note.text, note.status])).toEqual([['一つ目の指示', 'requested'], ['二つ目の指示', 'requested']]);
    await page.waitForTimeout(1000); // 自動の Enter（貼ってから 400ms 後）が来ないことを確かめる間
    expect((await lastRecord(request, project.id))?.status).toBe('pending');
    await openNotes(page);
    await expect(notesMessage(page)).toHaveText(M.pastedUnsure);
    await shot(page, '4-pasted-unsure');
    // 利用者が入力欄を確かめて Enter を押すと送られる（作業中）
    await openAiTab(page);
    await (await terminalConnected(page)).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await lastRecord(request, project.id))?.status).toBe('processing');

    // 2. 端末に書きかけ（打ったが送っていない文）がある時は、依頼を作らずに断る（指示は open のまま）
    await openNotes(page);
    await page.getByRole('button', { name: '前の依頼を取り消す' }).click();
    await expect.poll(() => statuses(page, project.id)).toEqual(['open', 'open']);
    await openAiTab(page);
    const term = await terminalConnected(page);
    await term.click();
    await page.keyboard.type('draft-words');
    await expect(term).toContainText('draft-words');
    await openNotes(page);
    await requestButton(page, 2).click();
    await expect(page.getByRole('alert').filter({ hasText: M.draftRefused })).toBeVisible();
    expect(await statuses(page, project.id)).toEqual(['open', 'open']);
    expect(await requestView(request, project.id)).toMatchObject({ id: pasted.id, state: 'cancelled' }); // 新しい依頼は作られていない
  } finally {
    await leaveFreshAi(page).catch(() => {});
    await page.goto('about:blank');
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});
