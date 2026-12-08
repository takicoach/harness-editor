import { test, expect, type Page } from '@playwright/test';
import { removeTempProject } from './helpers';
import {
  clipOf, createNativeProject, expectAutoSaveOff, ffmpegSample, openGroup, openNative, reloadNative, save, selectClip, session, settled, storedDocument,
} from './nativeMediaContractHelpers';
import type { SequenceClip, SequenceDocument } from '../src/core/sequence/model';

/**
 * 新しい編集画面（native）の、クリップごとの速度と BGM の自動音量調整（ダッキング）の保存の契約（2026-10-15）。
 * 旧画面の smoke.spec.ts:2814（区間ごとの速度→保存→再読込）・:2202（ダッキングの切替と強さ）は旧プレイヤー待ちで永久に通らず退役した。
 * 速度は scripts/native-speed-ui-audit.ts（nativeSpeedSettings.e2e.test.ts）が登録・個別指定・全体の倍率の保存再読込を見ている。
 * ここではそこに無い「個別に指定した倍率が保存・再読込で残る」だけを確かめる。
 * ダッキングは単体（NativeDuckingSettings.test.tsx）と書き出し（nativeExportDucking.e2e.test.ts）だけで、画面から保存する検査が無かった。
 */

/** 3 秒・30fps の映像＋原音。 */
const VIDEO = ffmpegSample('speed.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=521:sample_rate=48000', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart']);

const videoClips = (document: SequenceDocument): SequenceClip[] =>
  document.clips.filter(clip => clip.content.kind === 'video').sort((a, b) => a.startFrame - b.startFrame);
const override = (clip: SequenceClip) => clip.speed?.kind === 'main' ? clip.speed.override : undefined;

/** API で映像（と連動する原音）を 45 コマ目で 2 つに分ける（区間ごとに速度を変える前提づくり）。 */
async function splitAt(page: Page, id: string, frame: number): Promise<void> {
  const state = await session(page, id), video = videoClips(state.document)[0]!;
  const response = await page.request.post(`/api/sequence/command?id=${encodeURIComponent(id)}`, { data: {
    sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: crypto.randomUUID(),
    command: { type: 'split', clipIds: [video.id], frame, linked: true },
  } });
  expect(response.status(), await response.text()).toBe(200);
}

test('分けた映像の片方だけ速度を個別に指定すると、保存・再読込後もその倍率が残り、もう片方は全体の速度のまま', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, 'native-clip-speed', VIDEO);
  try {
    await splitAt(page, project.id, 45);
    await openNative(page, project.id);
    const [first, second] = videoClips((await session(page, project.id)).document);
    expect(first && second, '映像が 2 つに分かれている').toBeTruthy();

    // 全体の速度へ 2 つの映像（と原音）を登録する（個別の指定はこの後でできる）。
    await openGroup(page, 'project');
    const options = page.locator('.native-speed-options input[type=checkbox]');
    await expect(options).toHaveCount(2);
    for (const option of await options.all()) await option.check();
    await page.getByRole('button', { name: '選んだ映像と原音を登録', exact: true }).click();
    await expect(page.getByLabel('全体の倍率', { exact: true })).toHaveValue('1');
    await settled(page, project.id);

    await selectClip(page, first!.id);
    await openGroup(page, 'time');
    await page.getByLabel('速度の指定', { exact: true }).selectOption('override');
    const rate = page.getByLabel('このクリップの倍率', { exact: true });
    await expect(rate).toHaveValue('1');
    await rate.fill('0.5');
    await rate.press('Enter');
    await expect.poll(async () => override(clipOf((await session(page, project.id)).document, first!.id))).toEqual({ num: 1, den: 2 });
    expect(override(clipOf((await session(page, project.id)).document, second!.id))).toBeUndefined();
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');

    await save(page);
    const stored = storedDocument(project.dir);
    expect(override(clipOf(stored, first!.id))).toEqual({ num: 1, den: 2 });
    expect(override(clipOf(stored, second!.id))).toBeUndefined();

    await reloadNative(page);
    await selectClip(page, first!.id);
    await openGroup(page, 'time');
    await expect(page.getByLabel('速度の指定', { exact: true })).toHaveValue('override');
    await expect(page.getByLabel('このクリップの倍率', { exact: true })).toHaveValue('0.5');
    await selectClip(page, second!.id);
    await openGroup(page, 'time');
    await expect(page.getByLabel('速度の指定', { exact: true })).toHaveValue('global');
    await expect(page.getByLabel('このクリップの倍率', { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('「BGMの自動音量調整」を ON にして強さを「強」にすると未保存になり、保存・再読込後も残る', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expectAutoSaveOff(page);
  const project = await createNativeProject(page, 'native-ducking');
  try {
    await openNative(page, project.id);
    expect((await session(page, project.id)).document.ducking).toEqual({ enabled: false, strength: 'mid' });
    await openGroup(page, 'project');
    await expect(page.getByRole('heading', { name: 'BGMの自動音量調整', exact: true })).toBeVisible();
    const controls = page.getByRole('group', { name: 'ダッキング', exact: true });
    const toggle = controls.locator('.tb-duck-toggle'), strong = controls.getByRole('button', { name: '強', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(strong).toBeDisabled();

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(strong).toBeEnabled();
    await strong.click();
    await expect(strong).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await session(page, project.id)).document.ducking).toEqual({ enabled: true, strength: 'strong' });
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
    expect(storedDocument(project.dir).ducking).toEqual({ enabled: false, strength: 'mid' });

    await save(page);
    expect(storedDocument(project.dir).ducking).toEqual({ enabled: true, strength: 'strong' });
    await reloadNative(page);
    await openGroup(page, 'project');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(strong).toHaveAttribute('aria-pressed', 'true');
    await expect(controls.getByRole('button', { name: '中', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
