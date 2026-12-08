import { pickAdd } from './native-tool-helpers';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_ROOT, removeTempProject } from './helpers';
import type { SequenceDocument } from '../src/core/sequence/model';

/**
 * 保存まわりの利用者向けの契約を、今の編集画面（native）で確かめる（2026-10-15）。
 * 旧画面の spec（project-switch-unsaved・smoke の字幕編集と音声の設定欄）は旧プレイヤー待ちで永久に通らず退役した。
 * その中で、保存・データの消失に関わる 3 つの契約だけをここで作り直した（docs/reports/2026-10-15-legacy-player-spec-retirement.md）。
 *
 * 案件は sample-project の動画（映像＋原音）から新形式で作り、字幕は画面の「T テキスト」で 1 件足して保存してから使う。
 * （旧形式の sample-project を移行すると「画像を読み取れません」で止まるため、移行経由にはしない。）
 * 自動保存は e2e では既定 OFF（playwright.config.ts の SME_AUTO_SAVE=0）。「自動保存に助けられて残った」ではないことを
 * /api/config で確かめてから操作する。
 */

interface SessionState { document: SequenceDocument; dirty: boolean; savedRevision: number }

async function session(page: Page, id: string): Promise<SessionState> {
  const response = await page.request.post(`/api/sequence/session?id=${encodeURIComponent(id)}`, { data: {} });
  expect(response.status()).toBe(200);
  return response.json() as Promise<SessionState>;
}
function storedDocument(dir: string): SequenceDocument {
  return (JSON.parse(readFileSync(join(dir, '.harness', 'project.v2.json'), 'utf8')) as { document: SequenceDocument }).document;
}
function captionText(document: SequenceDocument, clipId: string): string | undefined {
  const clip = document.clips.find(item => item.id === clipId);
  return clip?.content.kind === 'telop' ? (clip.content.data as { text?: string }).text : undefined;
}
async function expectAutoSaveOff(page: Page): Promise<void> {
  const config = await page.request.get('/api/config');
  expect(((await config.json()) as { autoSaveDefaultEnabled?: boolean }).autoSaveDefaultEnabled).toBe(false);
}
/** sample-project の動画から新形式の案件を作る（API。作成先は playwright.config.ts の SME_PROJECT_ROOT）。 */
async function createNativeProject(page: Page, prefix: string): Promise<{ id: string; dir: string }> {
  const name = `${prefix}-${process.pid}-${Date.now()}`;
  const created = await page.request.post(`/api/create-project?native=1&name=${encodeURIComponent(name)}&video=main.mp4`, {
    data: readFileSync(join(FIXTURES_ROOT, 'sample-project/public/main.mp4')),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = (await created.json() as { id: string }).id;
  return { id, dir: join(FIXTURES_ROOT, id) };
}
/** 案件を開き、再生できるまで待つ。 */
async function openNative(page: Page, id: string): Promise<void> {
  await page.goto(`/?project=${encodeURIComponent(id)}`);
  await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
}
/** 字幕（テキスト）を 1 件足して保存し、保存済みの状態から始める。 */
async function addSavedCaption(page: Page): Promise<void> {
  await pickAdd(page,'テロップ');
  await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.native-save-state')).toHaveText('保存済み');
}
/** 字幕一覧で最初の字幕の本文欄。clipId は欄の名前（「字幕本文 <id>」）から取る。 */
async function firstCaption(page: Page): Promise<{ clipId: string; original: string }> {
  await page.getByRole('tab', { name: '字幕一覧', exact: true }).click();
  const box = page.getByLabel(/^字幕本文 /).first();
  await expect(box).toBeVisible();
  const label = await box.getAttribute('aria-label');
  return { clipId: label!.replace(/^字幕本文 /, ''), original: await box.inputValue() };
}
/** 設定欄の群（見た目・動き・時間など）を開く。クリップを選ぶと既定の群以外は畳まれる。 */
async function openGroup(page: Page, group: string): Promise<void> {
  const button = page.locator(`.native-inspector-section[data-group="${group}"]>h3>button`);
  await expect(button).toHaveCount(1);
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}
async function typeCaption(page: Page, clipId: string, text: string): Promise<void> {
  const box = page.getByLabel(`字幕本文 ${clipId}`, { exact: true });
  await box.fill(text);
  await box.blur();
}

test('字幕本文を直すと未保存になり、元に戻すで戻り、保存すると再読込後も残る', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, 'native-caption-save');
  try {
    await openNative(page, project.id);
    await addSavedCaption(page);
    const { clipId, original } = await firstCaption(page);
    const marker = `保存の検査 ${Date.now()}`;
    expect(original).not.toBe(marker);

    await typeCaption(page, clipId, marker);
    await expect.poll(async () => captionText((await session(page, project.id)).document, clipId)).toBe(marker);
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
    expect(captionText(storedDocument(project.dir), clipId)).toBe(original);

    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect.poll(async () => captionText((await session(page, project.id)).document, clipId)).toBe(original);
    await expect(page.getByLabel(`字幕本文 ${clipId}`, { exact: true })).toHaveValue(original);

    await typeCaption(page, clipId, marker);
    await expect.poll(async () => captionText((await session(page, project.id)).document, clipId)).toBe(marker);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    expect(captionText(storedDocument(project.dir), clipId)).toBe(marker);

    await page.reload();
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByRole('tab', { name: '字幕一覧', exact: true }).click();
    await expect(page.getByLabel(`字幕本文 ${clipId}`, { exact: true })).toHaveValue(marker);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank');
    removeTempProject(project.dir);
  }
});

test('音声クリップの音量とフェードインを設定欄で変えると、保存・再読込後も残る', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, 'native-audio-save');
  try {
    await openNative(page, project.id);
    const before = (await session(page, project.id)).document;
    const audio = before.clips.find(clip => clip.content.kind === 'audio');
    expect(audio, '移した案件に音声クリップがある').toBeDefined();
    if (audio?.content.kind !== 'audio') throw new Error('音声クリップがありません');
    const fps = before.fps.num / before.fps.den;
    expect(audio.content.settings.gainDb).not.toBe(-6);
    expect(audio.content.settings.fadeInFrames).not.toBe(Math.round(0.5 * fps));

    await page.locator(`[data-native-clip-id="${audio.id}"]`).first().click();
    const gain = page.getByLabel('音量（dB）', { exact: true });
    await expect(gain).toBeVisible();
    await gain.fill('-6');
    await gain.press('Enter');
    // フェードは「動き」の群にある（音声を選んだ時の既定は「見た目」だけ開く）。
    await openGroup(page, 'motion');
    const fadeIn = page.getByLabel('フェードイン（秒）', { exact: true });
    await fadeIn.fill('0.5');
    await fadeIn.press('Enter');
    const settingsOf = async () => {
      const clip = (await session(page, project.id)).document.clips.find(item => item.id === audio.id);
      return clip?.content.kind === 'audio' ? { gainDb: clip.content.settings.gainDb, fadeInFrames: clip.content.settings.fadeInFrames } : null;
    };
    await expect.poll(settingsOf).toEqual({ gainDb: -6, fadeInFrames: Math.round(0.5 * fps) });
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    const stored = storedDocument(project.dir).clips.find(item => item.id === audio.id);
    expect(stored?.content.kind === 'audio' ? stored.content.settings : null).toMatchObject({ gainDb: -6, fadeInFrames: Math.round(0.5 * fps) });

    await page.reload();
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    await page.locator(`[data-native-clip-id="${audio.id}"]`).first().click();
    await expect(page.getByLabel('音量（dB）', { exact: true })).toHaveValue('-6');
    await openGroup(page, 'motion');
    await expect(page.getByLabel('フェードイン（秒）', { exact: true })).toHaveValue('0.5');
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank');
    removeTempProject(project.dir);
  }
});

test('未保存の編集を持ったまま別の案件へ切り替えて戻っても、編集が残っている', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const a = await createNativeProject(page, 'native-switch-a'), b = await createNativeProject(page, 'native-switch-b');
  try {
    await openNative(page, a.id);
    await addSavedCaption(page);
    const { clipId, original } = await firstCaption(page);
    const marker = `切り替えでも消えない字幕 ${Date.now()}`;
    await typeCaption(page, clipId, marker);
    await expect.poll(async () => (await session(page, a.id)).dirty).toBe(true);
    expect(captionText(storedDocument(a.dir), clipId)).toBe(original);

    const list = page.getByRole('region', { name: 'プロジェクト一覧' });
    await page.getByRole('tablist', { name: '左パネル', exact: true }).getByRole('tab', { name: 'プロジェクト', exact: true }).click();
    await list.locator('.fb-item', { hasText: b.id }).click();
    // B が本当に開いた（存在検査。切り替わっていなければ以降の検査は無意味）。
    await expect(page).toHaveURL(new RegExp(`project=${b.id}`), { timeout: 30_000 });
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(list.locator('.fb-item.active', { hasText: b.id })).toHaveCount(1);
    // 切り替える前に A の編集が保存された。
    expect(captionText(storedDocument(a.dir), clipId)).toBe(marker);

    await list.locator('.fb-item', { hasText: a.id }).click();
    await expect(page).toHaveURL(new RegExp(`project=${a.id}`), { timeout: 30_000 });
    await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByRole('tab', { name: '字幕一覧', exact: true }).click();
    await expect(page.getByLabel(`字幕本文 ${clipId}`, { exact: true })).toHaveValue(marker);
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank');
    removeTempProject(a.dir);
    removeTempProject(b.dir);
  }
});
