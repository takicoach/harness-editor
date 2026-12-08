import { pickAdd } from './native-tool-helpers';
import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFfmpegBin } from '../src/server/resolveFfmpeg';
import { FIXTURES_ROOT } from './helpers';
import type { SequenceClip, SequenceDocument } from '../src/core/sequence/model';

/**
 * 編集操作の spec（native-timeline-edit・native-asset-placement・native-style-shape）で共有する手順。
 * 案件は API で新形式に作り、状態は `/api/sequence/session` とディスクの `.harness/project.v2.json` で確かめる
 * （作り方は tests/native-save-contracts.spec.ts と同じ）。
 */

export interface SessionState { document: SequenceDocument; dirty: boolean; savedRevision: number; sessionId: string }

export async function session(page: Page, id: string): Promise<SessionState> {
  const response = await page.request.post(`/api/sequence/session?id=${encodeURIComponent(id)}`, { data: {} });
  expect(response.status()).toBe(200);
  return response.json() as Promise<SessionState>;
}
export function storedDocument(dir: string): SequenceDocument {
  return (JSON.parse(readFileSync(join(dir, '.harness', 'project.v2.json'), 'utf8')) as { document: SequenceDocument }).document;
}
export function clipOf(document: SequenceDocument, clipId: string): SequenceClip | undefined {
  return document.clips.find(clip => clip.id === clipId);
}
/** e2e では自動保存が既定 OFF（playwright.config.ts の SME_AUTO_SAVE=0）。「自動保存に助けられた」ではないことを先に確かめる。 */
export async function expectAutoSaveOff(page: Page): Promise<void> {
  const config = await page.request.get('/api/config');
  expect(((await config.json()) as { autoSaveDefaultEnabled?: boolean }).autoSaveDefaultEnabled).toBe(false);
}

/**
 * 試料の置き場は作業ツリーの外（OS の一時フォルダ）にする。作業ツリーへ書くと e2e 中の Vite が読み直すことがあるため。
 * 作った試料は disposeSamples で消す。
 */
export function makeSampleDir(): string {
  return mkdtempSync(join(tmpdir(), 'native-edit-samples-'));
}
export function disposeSamples(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}
export function ffmpeg(args: string[]): void {
  const bin = resolveFfmpegBin();
  if (!bin.ok) throw new Error(bin.message);
  execFileSync(bin.bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}
/** 6 秒・30fps・640x360 の映像＋原音（sample-project の main.mp4 は 1 秒しかなく、タイムラインの操作に短すぎる）。 */
export function makeVideo(path: string, seconds = 6): string {
  ffmpeg(['-f', 'lavfi', '-i', `color=0x24486b:size=640x360:rate=30:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=48000:duration=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path]);
  return path;
}
export function makePng(path: string, color = '0xd9534f'): string {
  ffmpeg(['-f', 'lavfi', '-i', `color=${color}:size=320x180`, '-frames:v', '1', path]);
  return path;
}

/** 新形式の案件を API で作る（作成先は playwright.config.ts の SME_PROJECT_ROOT）。 */
export async function createNativeProject(page: Page, prefix: string, video: string): Promise<{ id: string; dir: string }> {
  const name = `${prefix}-${process.pid}-${Date.now()}`;
  const created = await page.request.post(`/api/create-project?native=1&name=${encodeURIComponent(name)}&video=main.mp4`, {
    data: readFileSync(video),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = (await created.json() as { id: string }).id;
  return { id, dir: join(FIXTURES_ROOT, id) };
}
/** 案件を開き、再生できるまで待つ。 */
export async function openNative(page: Page, id: string): Promise<void> {
  await page.goto(`/?project=${encodeURIComponent(id)}`);
  await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
  // 初回の配置の案内は playwright.config.ts の storageState で「見た」扱いにしてある。出ていたら共通の準備が効いていない（帯の分だけ並びがずれる）
  await expect(page.getByRole('region', { name: '編集タブの案内', exact: true })).toHaveCount(0);
}
export async function reloadNative(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
}
/**
 * コマンドも保存も走っておらず、プレビューが今の版を描き終えた状態まで待つ（scripts/native-audit-shared.ts の waitForEditorIdle と同じ見方）。
 */
export async function settled(page: Page, id: string): Promise<SessionState> {
  await expect(page.locator('.native-save-progress')).toHaveCount(0);
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
  const value = await session(page, id);
  await expect(page.locator('iframe[data-native-preview]')).toHaveAttribute('data-native-revision', String(value.document.revision));
  return value;
}
export async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.native-save-state')).toHaveText('保存済み');
}
/** 設定欄の群（見た目・動き・時間など）を開く。クリップを選ぶと既定の群以外は畳まれる。 */
export async function openGroup(page: Page, group: string): Promise<void> {
  const button = page.locator(`.native-inspector-section[data-group="${group}"]>h3>button`);
  await expect(button).toHaveCount(1);
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}
/** 左パネルの「素材」タブで、素材の種類（動画・画像・BGM・効果音）を選ぶ。 */
export async function materialTab(page: Page, kind: 'video' | 'image' | 'bgm' | 'se'): Promise<void> {
  await page.getByRole('tablist', { name: '左パネル', exact: true }).getByRole('tab', { name: '素材', exact: true }).click();
  const tab = page.getByRole('tablist', { name: '素材の種類', exact: true }).locator(`[data-value="${kind}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}
/** 「T テキスト」で字幕を 1 件足す（毎回新しいトラックに置かれる）。足したクリップの id を返す。 */
export async function addText(page: Page, id: string): Promise<string> {
  const before = await session(page, id);
  await pickAdd(page,'テロップ');
  await expect.poll(async () => (await session(page, id)).document.clips.length).toBe(before.document.clips.length + 1);
  const after = await settled(page, id);
  const added = after.document.clips.find(clip => clip.content.kind === 'telop' && !before.document.clips.some(old => old.id === clip.id));
  expect(added, '字幕が 1 件増えた').toBeDefined();
  return added!.id;
}
export function timelineZoom(page: Page) {
  return page.getByRole('slider', { name: 'タイムラインのズーム' });
}
export async function setZoom(page: Page, value: number): Promise<void> {
  const slider = timelineZoom(page);
  await slider.fill(String(value));
  await expect.poll(async () => Number(await slider.inputValue())).toBe(value);
}
