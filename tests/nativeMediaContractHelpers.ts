import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURES_ROOT } from './helpers';
import { resolveFfmpegBin } from '../src/server/resolveFfmpeg';
import type { SequenceClip, SequenceDocument } from '../src/core/sequence/model';

/**
 * 新しい編集画面（native）の書き出し・音声・色・素材の spec が共通に使う操作（2026-10-15）。
 * 手順は tests/native-save-contracts.spec.ts と scripts/native-audit-shared.ts に合わせている。
 */

export interface SessionState { sessionId: string; document: SequenceDocument; dirty: boolean; savedRevision: number }

/** サーバーが持つ今の編集状態（保存前の変更も入る）。 */
export async function session(page: Page, id: string): Promise<SessionState> {
  const response = await page.request.post(`/api/sequence/session?id=${encodeURIComponent(id)}`, { data: {} });
  expect(response.status()).toBe(200);
  return response.json() as Promise<SessionState>;
}

/** ディスクに保存された文書（.harness/project.v2.json）。 */
export function storedDocument(dir: string): SequenceDocument {
  return (JSON.parse(readFileSync(join(dir, '.harness', 'project.v2.json'), 'utf8')) as { document: SequenceDocument }).document;
}

/** e2e では自動保存が既定 OFF（playwright.config.ts の SME_AUTO_SAVE=0）。「自動保存に助けられて残った」でないことを先に確かめる。 */
export async function expectAutoSaveOff(page: Page): Promise<void> {
  const config = await page.request.get('/api/config');
  expect(((await config.json()) as { autoSaveDefaultEnabled?: boolean }).autoSaveDefaultEnabled).toBe(false);
}

/** 動画から新形式の案件を作る（API。作成先は playwright.config.ts の SME_PROJECT_ROOT）。既定は sample-project の動画（1 秒・映像＋原音）。 */
export async function createNativeProject(page: Page, prefix: string, video?: Buffer): Promise<{ id: string; dir: string }> {
  const name = `${prefix}-${process.pid}-${Date.now()}`;
  const created = await page.request.post(`/api/create-project?native=1&name=${encodeURIComponent(name)}&video=main.mp4`, {
    data: video ?? readFileSync(join(FIXTURES_ROOT, 'sample-project/public/main.mp4')),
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
  await waitForEditorIdle(page);
}

/** 再読込して、再生できるまで待つ。 */
export async function reloadNative(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
  await waitForEditorIdle(page);
}

/** コマンドも保存も走っていない状態まで待つ（scripts/native-audit-shared.ts の waitForEditorIdle と同じ）。 */
export async function waitForEditorIdle(page: Page): Promise<void> {
  // 編集画面は後読み（NativeApp.tsx）。案件を開いた直後・再読み込みの直後は、まだ描かれていないので下の 2 つが空のまま成り立つ。先に編集画面の保存状態の欄を待つ。
  if (new URL(page.url()).searchParams.has('project')) await page.locator('.native-header .native-save-state').waitFor({ state: 'attached' });
  await expect(page.locator('.native-save-progress')).toHaveCount(0);
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
}

/** 画面が受け取った版がサーバーの版に追いつき、プレビューがその版で描き終わるまで待つ。 */
export async function settled(page: Page, id: string): Promise<SessionState> {
  await waitForEditorIdle(page);
  const current = await session(page, id);
  await expect(page.locator(`iframe[data-native-preview][data-native-revision="${current.document.revision}"]`)).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.native-preview-status')).toHaveCount(0, { timeout: 30_000 });
  return current;
}

/**
 * 設定欄の群（見た目・動き・時間・案件全体など）を開く。クリップを選ぶと既定の群以外は畳まれる。
 * 見出しが無い・見えない（その種類に無い群）なら何もしない（scripts/native-audit-shared.ts の openGroup と同じ）。
 * 呼び出し側は直後にその群の欄を触るので、本当に無ければそこで落ちる。
 */
export async function openGroup(page: Page, group: string): Promise<void> {
  const button = page.locator(`.native-inspector-section[data-group="${group}"]>h3>button`);
  const count = await button.count();
  if (count > 1) throw new Error(`群「${group}」の見出しボタンが ${count} 個あります`);
  if (count === 0 || !await button.isVisible()) return;
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/** 数値欄に入れて Enter で確定する。 */
export async function commitField(page: Page, label: string, value: string): Promise<void> {
  const input = page.getByLabel(label, { exact: true });
  await expect(input).toBeVisible();
  await input.fill(value);
  await expect(input).toHaveValue(value);
  await input.press('Enter');
}

/** タイムラインのクリップを押して選ぶ。 */
export async function selectClip(page: Page, clipId: string): Promise<void> {
  const clip = page.locator(`[data-native-clip-id="${clipId}"]`).first();
  // 端（左 12px・上端）は F16（2026-11-30）で広げた端のつまみと境目のフェードの印の押せる範囲に入る。クリップの面の真ん中を押す。
  await clip.click();
  await expect(clip).toHaveAttribute('aria-pressed', 'true');
}

/** 再生位置（「再生位置」の 00:秒:コマ 表示）をコマ送りのキーで target へ動かし、プレビューがそのコマを描くまで待つ。fps は案件のコマ数／秒。 */
export async function seekFrame(page: Page, target: number, fps: number): Promise<void> {
  const label = page.getByLabel('再生位置', { exact: true });
  const read = async () => { const [m, s, f] = (await label.innerText()).split(':').map(Number); return (m! * 60 + s!) * fps + f!; };
  const text = (frame: number) => `${String(Math.floor(frame / fps / 60)).padStart(2, '0')}:${String(Math.floor(frame / fps) % 60).padStart(2, '0')}:${String(frame % fps).padStart(2, '0')}`;
  // 直前の操作（クリップの選択など）で起きたシークが落ち着くまで待ってから読む。
  let at = await read();
  for (let previous = NaN; previous !== at;) { previous = at; await page.waitForTimeout(100); at = await read(); }
  await page.getByTitle('1フレーム進む（→）', { exact: true }).focus();
  while (at !== target) {
    const step = Math.abs(target - at) >= 10 ? 10 : 1, direction = target > at ? 1 : -1;
    at += step * direction;
    await page.keyboard.press(`${step === 10 ? 'Shift+' : ''}Arrow${direction > 0 ? 'Right' : 'Left'}`);
    await expect(label).toHaveText(text(at));
  }
  await expect(page.locator(`iframe[data-native-preview][data-native-frame="${target}"]`)).toHaveCount(1, { timeout: 30_000 });
}

/** 保存して「保存済み」になるまで待つ。 */
export async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.native-save-state')).toHaveText('保存済み');
}

export function clipOf(document: SequenceDocument, clipId: string): SequenceClip {
  const clip = document.clips.find(item => item.id === clipId);
  if (!clip) throw new Error(`クリップ ${clipId} がありません`);
  return clip;
}

/** ffmpeg で一時フォルダに試料を作り、中身を返す（作業ツリーには書かない）。 */
export function ffmpegSample(name: string, args: string[]): Buffer {
  const ffmpeg = resolveFfmpegBin();
  if (!ffmpeg.ok) throw new Error(ffmpeg.message);
  const dir = mkdtempSync(join(tmpdir(), 'native-media-contract-'));
  try {
    const file = join(dir, name);
    execFileSync(ffmpeg.bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args, file]);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
