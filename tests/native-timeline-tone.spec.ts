import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_ROOT, removeTempProject } from './helpers';
import { addText, createNativeProject, openNative, setZoom } from './native-edit-helpers';
import { shotDir } from './shotDir';

/**
 * タイムラインの濃淡と背景の透過（2026-12-01、値の正本は .sdd/tl-contrast/DECISIONS.md）。
 * 鋼の作業画面・Harness 配置（仕上げタブ）のタイムラインと外枠が、持ち主の調整値の色で描かれることを、
 * 実際に当たった CSS の計算後の色で確かめる（明暗の両方）。背景の透過は、Mac の preload の口を模して
 * 入・切で根元の地・外枠・段の不透明度と、モニター・クリップが不透明のままであることを見る。
 * ライトのホームと設定の画面は灰色の段（地 #dfe0e1・欄 #d0d1d2〜#e5e5e6）で、文字のコントラストが 4.5 以上。
 */

const SHOTS = shotDir('timeline-tone');
const SAMPLE = join(FIXTURES_ROOT, 'sample-project/public/main.mp4');

type Rgba = [number, number, number, number];
const TONES = {
  dark: {
    lane: '#050505', laneAlt: '#141415', band: '#0f0f10', label: '#070808', labelFg: '#c4c4c4', sep: '#343537', rulerFg: '#cdcdcd', tick: '#28282a',
    clipFg: '#c5c5c5', chrome: '#111212', chromeFg: '#dbdbdc', playhead: '#ebebeb', sel: '#c9b580',
    video: ['#23292f', '#546573'], bgm: ['#232c2f', '#546b73'], telop: ['#2d2329', '#6f5563'],
  },
  light: {
    lane: '#e5e5e6', laneAlt: '#d0d1d2', band: '#dadbdc', label: '#dddedf', labelFg: '#545455', sep: '#b0b2b5', rulerFg: '#606061', tick: '#bbbcbf',
    clipFg: '#222323', chrome: '#dfe0e1', chromeFg: '#222222', playhead: '#111111', sel: '#655324',
    video: ['#afb8c0', '#758694'], bgm: ['#afbbc0', '#758b94'], telop: ['#bcb0b8', '#8e7785'],
  },
} as const;

function hex(value: string): Rgba {
  return [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)).concat(1) as Rgba;
}
function parse(value: string): Rgba {
  const match = value.match(/^rgba?\(([^)]+)\)$/);
  if (!match) throw new Error(`色として読めない値: ${value}`);
  const parts = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}
function expectColor(actual: string, want: string | Rgba, what: string): void {
  const a = parse(actual), w = typeof want === 'string' ? hex(want) : want;
  expect(a.slice(0, 3), `${what}: ${actual}`).toEqual(w.slice(0, 3));
  expect(Math.abs(a[3] - w[3]), `${what} の不透明度: ${actual}`).toBeLessThan(0.006);
}

async function styleOf(page: Page, selector: string, props: string[], pseudo?: string): Promise<Record<string, string>> {
  const element = page.locator(selector).first();
  await expect(element, `${selector} が画面にある`).toBeAttached();
  return element.evaluate((node, [names, pseudoElement]) => {
    const style = getComputedStyle(node, pseudoElement as string | undefined);
    return Object.fromEntries((names as string[]).map(name => [name, style.getPropertyValue(name)]));
  }, [props, pseudo ?? null] as const);
}

async function openWithTheme(page: Page, id: string, theme: 'dark' | 'light', glass?: { calls: boolean[] }): Promise<void> {
  await page.addInitScript(([t, withGlass]) => {
    localStorage.setItem('sme-theme', t as string);
    if (withGlass) {
      // Mac のデスクトップ版の preload の口を模す（呼ばれた値を残す）。
      const calls: boolean[] = [];
      (window as unknown as { __glassCalls: boolean[] }).__glassCalls = calls;
      (window as unknown as { harnessDesktop: unknown }).harnessDesktop = { getPathForFile: () => '', setWindowTheme: () => {}, setWindowGlass: (on: boolean) => calls.push(on) };
    }
  }, [theme, !!glass] as const);
  await openNative(page, id);
  await expect(page.locator('.native-timeline:not([data-timeline-chrome]) .native-clip').first()).toBeVisible();
}

test.describe('タイムラインの濃淡（鋼・Harness 配置）', () => {
  let project: { id: string; dir: string } | null = null;
  test.afterEach(() => { if (project) removeTempProject(project.dir); project = null; });

  for (const theme of ['dark', 'light'] as const) {
    test(`${theme}: 段・名前欄・目盛・クリップ・再生位置・選択・外枠が調整値の色`, async ({ page }) => {
      project = await createNativeProject(page, `tl-tone-${theme}`, SAMPLE);
      await openWithTheme(page, project.id, theme);
      const telopId = await addText(page, project.id);
      const t = TONES[theme], tl = '.native-timeline:not([data-timeline-chrome])';
      await expect(page.locator('html')).not.toHaveAttribute('data-glass');

      // 段（1 段目は地、2 段目は交互の地）と区切り線
      const tracks = page.locator(`${tl} .native-track`);
      expect(await tracks.count()).toBeGreaterThanOrEqual(3);
      const first = await tracks.nth(0).evaluate(node => getComputedStyle(node).backgroundColor);
      const second = await tracks.nth(1).evaluate(node => getComputedStyle(node).backgroundColor);
      expectColor(first, t.lane, '段の地');
      expectColor(second, t.laneAlt, '交互の段の地');
      const track = await styleOf(page, `${tl} .native-track`, ['border-bottom-color', 'border-bottom-width']);
      expectColor(track['border-bottom-color']!, t.sep, '段の区切り線');
      const label = await styleOf(page, `${tl} .native-track .native-track-label`, ['background-color', 'color', 'border-right-color']);
      expectColor(label['background-color']!, t.label, '名前欄の地');
      expectColor(label.color!, t.labelFg, '名前欄の文字');
      expectColor(label['border-right-color']!, t.sep, '名前欄の区切り線');
      const tick = await styleOf(page, `${tl} .native-ruler > span`, ['color', 'border-left-color']);
      expectColor(tick.color!, t.rulerFg, '目盛の数字');
      expectColor(tick['border-left-color']!, t.tick, '目盛の刻み');
      expectColor((await styleOf(page, `${tl} .native-ruler`, ['background-color']))['background-color']!, t.lane, '目盛の地');

      // 映像と音の間のすき間 3px（最初の音の段の上端）
      const gap = await styleOf(page, `${tl} .native-track-visual + .native-track-audio`, ['content', 'height', 'background-color'], '::before');
      expect(gap.height).toBe('3px');
      expectColor(gap['background-color']!, t.sep, '映像と音の間');

      // クリップの面と縁（種類ごと）と文字
      const video = await styleOf(page, `${tl} .native-track-visual .native-clip-video`, ['background-color']);
      expectColor(video['background-color']!, t.video[0], '映像の面（選んでいても変えない）');
      // 仕上げタブでは data-native-clip-id は切れ目ごとの欠片（.native-clip）を包む枠に付く。
      const telopClip = page.locator(`${tl} .native-clip[data-native-clip-id="${telopId}"], ${tl} [data-native-clip-id="${telopId}"] .native-clip`).first();
      await expect(telopClip).toBeVisible();
      // 足した字幕は選ばれた状態になるので、映像のクリップを選び直してから縁を測る。
      await page.locator(`${tl} .native-track-visual .native-clip-video`).first().click();
      await expect(telopClip).not.toHaveClass(/is-selected/);
      const telopStyle = await telopClip.evaluate(node => { const s = getComputedStyle(node); return [s.backgroundColor, s.borderTopColor]; });
      expectColor(telopStyle[0]!, t.telop[0], '補足（テロップ）の面');
      expectColor(telopStyle[1]!, t.telop[1], '補足（テロップ）の縁');
      expectColor((await styleOf(page, `${tl} .native-clip-name`, ['color'])).color!, t.clipFg, 'クリップの文字');

      // 再生位置の線（1px）
      const playhead = await styleOf(page, `${tl} .native-playhead`, ['width', 'background-color']);
      expect(playhead.width).toBe('1px');
      expectColor(playhead['background-color']!, t.playhead, '再生位置の線');

      // 選んだクリップ: 面は変えず、縁 1px＋内側 1px の枠
      await telopClip.click();
      await expect(telopClip).toHaveClass(/is-selected/);
      // 枠は短い移り変わり（--dur-hover）で入るので、終わるまで待つ。
      await expect.poll(() => telopClip.evaluate(node => getComputedStyle(node).boxShadow)).toMatch(/^rgb\(\d+, \d+, \d+\) 0px 0px 0px 1px inset$/);
      const selected = await telopClip.evaluate(node => { const s = getComputedStyle(node); return [s.backgroundColor, s.borderTopColor, s.borderTopWidth, s.boxShadow, s.outlineStyle]; });
      expectColor(selected[0]!, t.telop[0], '選んだクリップの面（変えない）');
      expectColor(selected[1]!, t.sel, '選んだクリップの縁');
      expect(selected[2]).toBe('1px');
      expectColor(selected[3]!.match(/rgba?\([^)]+\)/)![0], t.sel, '選んだクリップの内側の枠');
      expect(selected[4]).toBe('none');
      // 選んでいない映像・原音の面と縁
      const video2 = await styleOf(page, `${tl} .native-track-visual .native-clip-video:not(.is-selected)`, ['background-color', 'border-top-color']);
      expectColor(video2['background-color']!, t.video[0], '映像の面');
      expectColor(video2['border-top-color']!, t.video[1], '映像の縁');
      const audio = await styleOf(page, `${tl} .native-track-audio .native-clip:not(.is-selected)`, ['background-color', 'border-top-color']);
      expectColor(audio['background-color']!, t.bgm[0], '原音の面');
      expectColor(audio['border-top-color']!, t.bgm[1], '原音の縁');

      // 外枠（上の帯・下の帯・左右の欄）
      for (const [selector, what] of [['.native-header', '上の帯'], ['.native-status-bar', '下の帯'], ['.native-library', '左の欄'], ['.native-right-dock', '右の欄']] as const) {
        const frame = await styleOf(page, `.native-workspace ${selector}`, ['background-color', 'color']);
        expectColor(frame['background-color']!, t.chrome, `${what}の地`);
        expectColor(frame.color!, t.chromeFg, `${what}の文字`);
      }
      await page.screenshot({ path: join(SHOTS, `timeline-${theme}.png`) });
    });
  }
});

test.describe('背景の透過（Mac のデスクトップ版）', () => {
  let project: { id: string; dir: string } | null = null;
  test.afterEach(() => { if (project) removeTempProject(project.dir); project = null; });

  test('口の無いブラウザでは設定に項目を出さず、根元に印も付けない', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.home-card').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).not.toHaveAttribute('data-glass');
    await page.keyboard.press('Meta+Comma');
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(settings).toBeVisible();
    await expect(settings.locator('[data-settings-row="reduce-motion"]')).toBeVisible();
    await expect(settings.locator('[data-settings-row="window-glass"]')).toHaveCount(0);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`${theme}: 入（既定）で外枠・段は 83%、モニター・クリップは不透明。設定で切ると再起動なしで不透明に戻る`, async ({ page }) => {
      const glass = { calls: [] as boolean[] };
      project = await createNativeProject(page, `tl-glass-${theme}`, SAMPLE);
      await openWithTheme(page, project.id, theme, glass);
      const tl = '.native-timeline:not([data-timeline-chrome])', t = TONES[theme];
      await expect(page.locator('html')).toHaveAttribute('data-glass', '');
      await expect.poll(() => page.evaluate(() => (window as unknown as { __glassCalls: boolean[] }).__glassCalls.at(-1))).toBe(true);

      const root = await page.evaluate(() => [document.documentElement, document.body, document.getElementById('root')!].map(node => getComputedStyle(node).backgroundColor));
      for (const color of root) expect(parse(color)[3], `根元の地 ${color}`).toBe(0);
      expect(parse((await styleOf(page, '.native-workspace', ['background-color']))['background-color']!)[3]).toBe(0);
      for (const selector of ['.native-header', '.native-status-bar', '.native-library', '.native-right-dock']) {
        expectColor((await styleOf(page, `.native-workspace ${selector}`, ['background-color']))['background-color']!, [...hex(t.chrome).slice(0, 3), 0.83] as Rgba, `${selector} の地`);
      }
      expectColor((await styleOf(page, `${tl} .native-track .native-track-label`, ['background-color']))['background-color']!, [...hex(t.label).slice(0, 3), 0.83] as Rgba, '名前欄の地');
      // 段は名前欄の下を塗らない（83% が二重にならない）。名前欄の右から段の地。
      const lane = await styleOf(page, `${tl} .native-track`, ['background-image']);
      expect(lane['background-image']).toContain('linear-gradient');
      expect(lane['background-image']).toMatch(new RegExp(`rgba\\(${hex(t.lane).slice(0, 3).join(', ')}, 0\\.83\\)`));
      // 不透明のまま: モニター・クリップ・文字
      expect(parse((await styleOf(page, '.native-workspace .native-preview', ['background-color']))['background-color']!)[3]).toBe(1);
      const clip = await styleOf(page, `${tl} .native-clip-video`, ['background-color', 'color']);
      expectColor(clip['background-color']!, t.video[0], '透過の入のクリップの面（不透明）');
      expect(parse(clip.color!)[3]).toBe(1);
      await page.screenshot({ path: join(SHOTS, `glass-${theme}.png`) });
      // サムネのタブも同じ作業画面の中。画面（台）は自分の地を不透明に塗る。
      const thumbMode = page.getByRole('group', { name: 'モード' }).getByRole('button', { name: 'サムネ', exact: true });
      await thumbMode.click();
      await expect(page.locator('.native-thumbnail-stage')).toBeVisible();
      expect(parse((await styleOf(page, '.native-thumbnail-stage', ['background-color']))['background-color']!)[3], 'サムネの台は不透明').toBe(1);
      await page.screenshot({ path: join(SHOTS, `glass-thumbnail-${theme}.png`) });
      await page.getByRole('group', { name: 'モード' }).getByRole('button', { name: '仕上げ', exact: true }).click();
      await expect(page.locator(`${tl} .native-clip`).first()).toBeVisible();

      // 設定の「背景を透かす」を切る → 印が外れ、窓へ false を知らせ、地は不透明に戻る
      await page.keyboard.press('Meta+Comma');
      const settings = page.getByRole('dialog', { name: '設定', exact: true });
      await expect(settings).toBeVisible();
      expect(parse((await styleOf(page, '.nsp', ['background-color']))['background-color']!)[3], '設定の画面の地は透過の入でも不透明').toBe(1);
      const toggle = settings.getByRole('checkbox', { name: '背景を透かす' });
      await expect(toggle).toBeChecked();
      await toggle.click({ force: true });
      await expect(toggle).not.toBeChecked();
      await expect(page.locator('html')).not.toHaveAttribute('data-glass');
      await expect.poll(() => page.evaluate(() => (window as unknown as { __glassCalls: boolean[] }).__glassCalls.at(-1))).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem('sme-window-glass'))).toBe('0');
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      expect(parse(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor))[3]).toBe(1);
      expectColor((await styleOf(page, '.native-workspace .native-header', ['background-color']))['background-color']!, t.chrome, '切った後の上の帯');
      expectColor((await styleOf(page, `${tl} .native-track`, ['background-color']))['background-color']!, t.lane, '切った後の段の地');
    });
  }
});

/** 画面の 1 点の色（撮った PNG をページの canvas で読む）。透過の入の試験では窓の後ろ＝ブラウザの下地が透ける。 */
async function pixel(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${b64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png.toString('base64'));
}
/** 窓の後ろの色（ブラウザの下地。ダークの color-scheme では暗い）。作業画面を一瞬隠して、根元が透けた所を読む。 */
async function behindWindow(page: Page): Promise<number[]> {
  await page.evaluate(() => { (document.querySelector('.native-workspace') as HTMLElement).style.visibility = 'hidden'; });
  try { return await pixel(page, 40, 400); }
  finally { await page.evaluate(() => { (document.querySelector('.native-workspace') as HTMLElement).style.visibility = ''; }); }
}
/** 83% の色を窓の後ろの色の上に重ねた色。 */
const over = (color: string, behind: number[]) => hex(color).slice(0, 3).map((v, i) => 0.83 * v + 0.17 * behind[i]!);
function expectNear(actual: number[], want: number[], what: string): void {
  for (let i = 0; i < 3; i++) expect(Math.abs(actual[i]! - want[i]!), `${what}: ${actual.join(',')} ≒ ${want.map(Math.round).join(',')}`).toBeLessThanOrEqual(3);
}

test.describe('背景の透過の回帰（Codex 指摘 916c71fd）', () => {
  // ライトで測る（下地が白なので、透けた物との差が大きく出る）。
  let project: { id: string; dir: string } | null = null;
  test.afterEach(() => { if (project) removeTempProject(project.dir); project = null; });
  const tl = '.native-timeline:not([data-timeline-chrome])';

  test('横に送っても、名前欄（83%）の下にクリップ・目盛が透けず、窓の後ろだけが透ける', async ({ page }) => {
    project = await createNativeProject(page, 'tl-glass-scroll', SAMPLE);
    await page.setViewportSize({ width: 1600, height: 900 });
    await openWithTheme(page, project.id, 'light', { calls: [] });
    await setZoom(page, 12);
    const scroller = page.locator(tl);
    expect(await scroller.evaluate(node => node.scrollWidth - node.clientWidth), '横に送れる').toBeGreaterThan(300);
    await scroller.evaluate(node => { node.scrollLeft = 200; });
    // 送り量は中身に書かず（全要素の見た目の計算をやり直さない）、段にだけ書く。時間軸の描画には名前欄の下の切り幅を書く（段階 1-1）。
    await expect.poll(() => page.locator(`${tl} .native-track-audio`).first().evaluate(node => node.style.getPropertyValue('--tone-scroll-left'))).toBe('200px');
    expect(await page.locator(`${tl} .native-timeline-content`).evaluate(node => node.style.getPropertyValue('--tone-scroll-left')), '中身には書かない').toBe('');
    // 存在検査: 原音のクリップが名前欄の下まで回り込んでいる（左端が名前欄の右端より左）。
    const label = (await page.locator(`${tl} .native-track-audio .native-track-label`).boundingBox())!;
    const clip = (await page.locator(`${tl} .native-track-audio .native-clip`).first().boundingBox())!;
    expect(clip.x).toBeLessThan(label.x + label.width - 20);
    expect(clip.x + clip.width).toBeGreaterThan(label.x + label.width);
    // 名前欄の右寄りの空いた所（文字・道具の無い所）は、名前欄の 83% の下に窓の後ろだけ。
    const y = clip.y + clip.height / 2, behind = await behindWindow(page);
    expectNear(await pixel(page, label.x + label.width - 8, y), over(TONES.light.label, behind), '名前欄の下');
    // 名前欄の右ではクリップがそのまま描かれる（不透明の面）。
    expectNear(await pixel(page, label.x + label.width + 30, clip.y + clip.height - 4), hex(TONES.light.bgm[0]).slice(0, 3), '名前欄の右のクリップ');
    // 目盛の数字・刻み・再生位置も同じ決まりで切る。
    for (const selector of [`${tl} .native-ruler > span`, `${tl} .native-playhead`]) {
      expect(await page.locator(selector).first().evaluate(node => getComputedStyle(node).clipPath), selector).toMatch(/^inset\(/);
    }
  });

  test('窓が広い・縮小して中身が見えている幅より狭い時も、中身より右を段の地（83%）で塗る', async ({ page }) => {
    project = await createNativeProject(page, 'tl-glass-wide', SAMPLE);
    await page.setViewportSize({ width: 2400, height: 900 });
    await openWithTheme(page, project.id, 'light', { calls: [] });
    const minZoom = Number(await page.getByRole('slider', { name: 'タイムラインのズーム' }).getAttribute('min'));
    await setZoom(page, minZoom);
    const scroller = page.locator(tl);
    const widths = await scroller.evaluate(node => [node.clientWidth, (node.querySelector('.native-timeline-content') as HTMLElement).offsetWidth]);
    expect(widths[1], `中身 ${widths[1]}px が見えている幅 ${widths[0]}px より狭い`).toBeLessThan(widths[0]! - 40);
    const box = (await scroller.boundingBox())!;
    const row = (await page.locator(`${tl} .native-track-audio`).boundingBox())!;
    // 中身の右の余り（段の高さの所と、段より下の所）。段の地（83%）の下に窓の後ろ。
    const behind = await behindWindow(page);
    expectNear(await pixel(page, box.x + box.width - 12, row.y + row.height / 2), over(TONES.light.lane, behind), '中身より右（段の高さ）');
    expectNear(await pixel(page, box.x + box.width - 12, box.y + box.height - 6), over(TONES.light.lane, behind), '中身より右（段より下）');
    // 中身の中の段は二重に塗らない（交互の段の 83% のまま）。
    const inside = (await page.locator(`${tl} .native-track-audio .native-clip`).first().boundingBox())!;
    expectNear(await pixel(page, inside.x + inside.width + 8, row.y + row.height - 6), over(TONES.light.laneAlt, behind), '中身の中の段（上端 3px は映像と音の間）');
  });

  test('横に送っても、フェードの設定の ▼（動画の最初の端）が名前欄の下に透けない', async ({ page }) => {
    // 2cac90c3 の切り取りは --tone-x を持つ要素だけに効き、▼ は持っていなかった（名前欄の 83% の下に薄く透けていた）。
    project = await createNativeProject(page, 'tl-glass-fade', SAMPLE);
    await page.setViewportSize({ width: 1600, height: 900 });
    await openWithTheme(page, project.id, 'light', { calls: [] });
    await setZoom(page, 12);
    const scroller = page.locator(tl), head = page.locator(`${tl} .native-scene-fade-edge`).first();
    await expect(head, '動画の最初の ▼').toBeVisible();
    await scroller.evaluate(node => { node.scrollLeft = 60; });
    await expect.poll(() => page.locator(`${tl} .native-ruler`).evaluate(node => node.style.getPropertyValue('--tone-scroll-left'))).toBe('60px');
    // 存在検査: ▼ がすっかり名前欄の下にある。
    const label = (await page.locator(`${tl} .native-ruler-label`).boundingBox())!, mark = (await head.boundingBox())!;
    expect(mark.x).toBeGreaterThan(label.x + 40);
    expect(mark.x + mark.width).toBeLessThan(label.x + label.width - 4);
    const behind = await behindWindow(page);
    expectNear(await pixel(page, mark.x + mark.width / 2, mark.y + 6), over(TONES.light.label, behind), '名前欄の下（▼ の所）');
    for (const selector of [`${tl} .native-scene-fade-edge`]) {
      expect(await page.locator(selector).first().evaluate(node => getComputedStyle(node).clipPath), selector).toMatch(/^inset\(/);
    }
  });

  test('仕上げで試し中のクリップを選んでも、試し中の枠（2px）は消えない', async ({ page }) => {
    project = await createNativeProject(page, 'tl-trial', SAMPLE);
    await openWithTheme(page, project.id, 'dark');
    const pieces = page.locator(`${tl} .native-clip-pieces`).first();
    await expect(pieces, '仕上げでは欠片の枠で描く').toBeVisible();
    await pieces.click();
    const piece = pieces.locator('.native-clip').first();
    await expect(piece).toHaveClass(/is-selected/);
    // 試し中の印は親の .native-clip-pieces に付く（NativeTimeline の仕上げの描画と同じ形）。
    const outline = await pieces.evaluate(node => {
      node.classList.add('native-clip-trial');
      const style = getComputedStyle(node.querySelector('.native-clip')!);
      return [style.outlineStyle, style.outlineWidth];
    });
    expect(outline).toEqual(['solid', '2px']);
  });
});

/** 開く前の案件に指示を書いておく（同じ時刻に並べると一覧の吹き出しが下の段へ積み重なる）。 */
function seedNotes(dir: string, count: number, frame = 0): void {
  const file = join(dir, '.harness', 'project.v2.json');
  const data = JSON.parse(readFileSync(file, 'utf8')) as { document: Record<string, unknown> };
  const now = new Date().toISOString();
  data.document.editNotes = Array.from({ length: count }, (_, i) => ({ id: `tone-note-${i}`, text: `指示その${i + 1}`, createdAt: now, updatedAt: now, version: 1, status: 'open', frame, resolution: 'frame-only' }));
  writeFileSync(file, JSON.stringify(data));
}

test.describe('背景の透過の回帰 2（Codex 指摘 2cac90c3）', () => {
  let project: { id: string; dir: string } | null = null;
  test.afterEach(() => { if (project) removeTempProject(project.dir); project = null; });
  const tl = '.native-timeline:not([data-timeline-chrome])';
  async function openBoard(page: Page, notes: number, zoom?: number): Promise<void> {
    project = await createNativeProject(page, `tl-notes-${notes}`, SAMPLE);
    seedNotes(project.dir, notes);
    await page.setViewportSize({ width: 1600, height: 900 });
    await openWithTheme(page, project.id, 'light', { calls: [] });
    if (zoom) await setZoom(page, zoom); // 一覧を開くとズームの欄は隠れる
    await page.locator('.native-edit-notes-toggle').click();
    await expect(page.locator(`${tl} .native-edit-notes-board [data-edit-note-id]`)).toHaveCount(notes);
  }

  test('指示の一覧を横に送っても、吹き出しと縦の線が名前欄の下に透けない', async ({ page }) => {
    await openBoard(page, 1, 12);
    const scroller = page.locator(tl);
    // 吹き出し（短い文）が名前欄の右端をまたぐ量だけ送る。
    await scroller.evaluate(node => { node.scrollLeft = 40; });
    await expect.poll(() => page.locator(`${tl} .native-edit-notes-board`).evaluate(node => node.style.getPropertyValue('--tone-scroll-left'))).toBe('40px');
    const label = (await page.locator(`${tl} .native-edit-notes-board > .native-track-label`).boundingBox())!;
    const pill = (await page.locator(`${tl} .native-edit-note-pill`).first().boundingBox())!;
    expect(pill.x, '吹き出しが名前欄の下まで回り込んでいる').toBeLessThan(label.x + label.width - 20);
    expect(pill.x + pill.width).toBeGreaterThan(label.x + label.width);
    const behind = await behindWindow(page);
    expectNear(await pixel(page, label.x + label.width - 8, pill.y + pill.height / 2), over(TONES.light.band, behind), '名前欄の下（吹き出しの高さ）');
    for (const selector of [`${tl} .native-edit-note-pill`, `${tl} .native-edit-notes-board-line`]) {
      expect(await page.locator(selector).first().evaluate(node => getComputedStyle(node).clipPath), selector).toMatch(/^inset\(/);
    }
  });

  test('指示が同じ時刻に積み重なって一覧が長くても、段の下端からではなく一覧の下端から塗る（二重に塗らない）', async ({ page }) => {
    await openBoard(page, 24);
    const content = page.locator(`${tl} .native-timeline-content`);
    const geometry = await content.evaluate(element => {
      const node = element as HTMLElement;
      const board = node.querySelector('.native-edit-notes-board') as HTMLElement;
      const after = getComputedStyle(node, '::after');
      return { image: getComputedStyle(node).backgroundImage, rowsBottom: parseFloat(node.style.getPropertyValue('--tone-rows-bottom')),
        boardBottom: board.offsetTop + board.offsetHeight, height: node.offsetHeight, afterHeight: parseFloat(after.height), afterContent: after.content };
    });
    // 存在検査: 一覧は隠れている段の下端（layout.bottom）より下まで続いている。
    expect(geometry.boardBottom, JSON.stringify(geometry)).toBeGreaterThan(geometry.rowsBottom + 100);
    expect(geometry.image, '段の下端から塗る中身の地は使わない').toBe('none');
    expect(geometry.afterContent).toBe('""');
    expect(geometry.boardBottom + geometry.afterHeight, '塗るのは一覧の下端から中身の終わりまで').toBe(geometry.height);
    // 一覧の下の余白は段の地（83%）で塗られている。
    await page.locator(tl).evaluate(node => { node.scrollTop = node.scrollHeight; });
    const box = (await page.locator(tl).boundingBox())!;
    const behind = await behindWindow(page);
    expectNear(await pixel(page, box.x + box.width / 2, box.y + box.height - 6), over(TONES.light.lane, behind), '一覧の下の余白');
  });
});

test('目盛の小さい刻み（.native-ruler-minor）も目盛の刻みの色', async ({ page }) => {
  const project = await createNativeProject(page, 'tl-minor', SAMPLE);
  await page.setViewportSize({ width: 1600, height: 900 }); // 狭い窓ではズームの欄が隠れる
  try {
    for (const theme of ['dark', 'light'] as const) {
      // 明暗ごとに新しいページ（addInitScript が前の明暗の分と重ならないように）
      const themed = await page.context().newPage();
      try {
        await themed.setViewportSize({ width: 1600, height: 900 });
        await openWithTheme(themed, project.id, theme);
        await setZoom(themed, 12);
        const minor = themed.locator('.native-timeline:not([data-timeline-chrome]) .native-ruler-minor').first();
        await expect(minor).toBeAttached();
        expectColor(await minor.evaluate(node => getComputedStyle(node).backgroundColor), TONES[theme].tick, `${theme} の小さい刻み`);
      } finally { await themed.close(); }
    }
  } finally { removeTempProject(project.dir); }
});

test.describe('ライトのホームと設定の画面（灰色の段）', () => {
  /** 見えている文字の要素ごとに、文字色と実際の地（祖先をたどって最初の不透明な地、半透明は重ねる）のコントラストを測る。 */
  async function lowContrast(page: Page, scope: string): Promise<string[]> {
    return page.evaluate((selector) => {
      const parse = (value: string): number[] => {
        const m = value.match(/^rgba?\(([^)]+)\)$/);
        if (!m) return [0, 0, 0, 0];
        const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
        return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
      };
      const lum = (c: number[]) => { const ch = c.slice(0, 3).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!; };
      const backdrop = (node: Element | null): number[] => {
        const layers: number[][] = [];
        for (let el = node; el; el = el.parentElement) {
          const bg = parse(getComputedStyle(el).backgroundColor);
          if (bg[3]! > 0) layers.push(bg);
          if (bg[3] === 1) break;
        }
        let out = [255, 255, 255];
        for (const layer of layers.reverse()) out = out.map((v, i) => layer[3]! * layer[i]! + (1 - layer[3]!) * v);
        return out;
      };
      const bad: string[] = [];
      const root = document.querySelector(selector)!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const seen = new Set<Element>();
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const el = text.parentElement;
        if (!el || seen.has(el) || !text.textContent?.trim()) continue;
        seen.add(el);
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (!rect.width || !rect.height || style.visibility === 'hidden' || el.closest('[hidden],[aria-hidden="true"],:disabled,[aria-disabled="true"],.home-card-thumb,.status-badge')) continue;
        let opacity = 1;
        for (let a: Element | null = el; a; a = a.parentElement) opacity *= Number(getComputedStyle(a).opacity);
        if (opacity < 0.99) continue; // 押せない・薄くした物は対象外（WCAG の除外と同じ）
        const fg = parse(style.color), bg = backdrop(el);
        const mixed = fg.slice(0, 3).map((v, i) => fg[3]! * v + (1 - fg[3]!) * bg[i]!);
        const l1 = lum(mixed), l2 = lum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        if (ratio < 4.5) bad.push(`${ratio.toFixed(2)} 「${text.textContent.trim().slice(0, 24)}」 ${style.color} on rgb(${bg.map(Math.round).join(',')}) <${el.className}>`);
      }
      return bad;
    }, scope);
  }

  test('地は #dfe0e1、欄・カードは #d0d1d2〜#e5e5e6、文字は 4.5 以上（透過の入でも不透明）', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('sme-theme', 'light');
      (window as unknown as { harnessDesktop: unknown }).harnessDesktop = { getPathForFile: () => '', setWindowTheme: () => {}, setWindowGlass: () => {} };
    });
    await page.goto('/');
    await expect(page.locator('.home-card').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('data-glass', '');
    const home = await styleOf(page, 'main.native-home-app', ['background-color']);
    expectColor(home['background-color']!, '#dfe0e1', 'ホームの地');
    const inRange = (color: string) => { const [r, g, b, a] = parse(color); return a === 1 && [r, g, b].every(v => v >= 0xd0 && v <= 0xe6); };
    const card = await styleOf(page, '.native-home-app .home-card', ['background-color']);
    expect(inRange(card['background-color']!), `カードの地 ${card['background-color']}`).toBe(true);
    expect(card['background-color']).not.toBe(home['background-color']);
    expect(await lowContrast(page, 'main.native-home-app')).toEqual([]);
    await page.screenshot({ path: join(SHOTS, 'home-light.png') });

    await page.keyboard.press('Meta+Comma');
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(settings).toBeVisible();
    const page0 = await styleOf(page, '.nsp', ['background-color']);
    expectColor(page0['background-color']!, '#dfe0e1', '設定の地');
    const nav = await styleOf(page, '.nsp-nav', ['background-color']);
    expect(inRange(nav['background-color']!), `設定の左の一覧の地 ${nav['background-color']}`).toBe(true);
    expect(nav['background-color']).not.toBe(page0['background-color']);
    expect(await lowContrast(page, '.nsp')).toEqual([]);
    await page.screenshot({ path: join(SHOTS, 'settings-light.png') });
  });

  test('ダークのホームは今のまま（灰色の段を当てない）', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('sme-theme', 'dark'));
    await page.goto('/');
    await expect(page.locator('.home-card').first()).toBeVisible({ timeout: 15_000 });
    const bg = await page.locator('main.native-home-app').evaluate(node => getComputedStyle(node).getPropertyValue('--bg-0').trim());
    expect(bg).toBe('#020202');
  });
});

test.describe('FPS メーター（設定で入れた時だけ・Harness 配置）', () => {
  let project: { id: string; dir: string } | null = null;
  test.afterEach(() => { if (project) removeTempProject(project.dir); project = null; });

  for (const theme of ['dark', 'light'] as const) {
    test(`${theme}: 既定は出さない。設定で入れると右下に直近 1 秒の fps・p95・最悪を出し、切ると消える`, async ({ page }) => {
      project = await createNativeProject(page, `tl-fps-${theme}`, SAMPLE);
      await openWithTheme(page, project.id, theme);
      const meter = page.getByRole('status', { name: 'FPS メーター' });
      await expect(meter).toHaveCount(0);

      await page.keyboard.press('Meta+Comma');
      const settings = page.getByRole('dialog', { name: '設定', exact: true });
      const toggle = settings.locator('[data-settings-row="fps-meter"]').getByRole('checkbox', { name: 'FPS メーターを出す' });
      await expect(toggle).not.toBeChecked();
      await toggle.click({ force: true });
      await expect(toggle).toBeChecked();
      expect(await page.evaluate(() => localStorage.getItem('sme-fps-meter'))).toBe('1');
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);

      await expect(meter).toBeVisible();
      // 4 回/秒の書き込みで数字が入る（rAF の間隔から）。
      await expect.poll(() => meter.locator('[data-fps-value="fps"]').textContent()).toMatch(/^\d+\.\d$/);
      await expect(meter.locator('[data-fps-value="p95"]')).toHaveText(/^\d+\.\d$/);
      await expect(meter.locator('[data-fps-value="worst"]')).toHaveText(/^\d+\.\d$/);
      // 文字は 11px 以上・等幅の数字。面と縁は鋼のトークン（明暗で替わる）。右下の、下端の帯より上。
      const style = await styleOf(page, '.fpsm', ['font-size', 'font-variant-numeric', 'background-color', 'border-top-color', 'border-top-width', 'pointer-events']);
      expect(parseFloat(style['font-size']!)).toBeGreaterThanOrEqual(11);
      expect(style['font-variant-numeric']).toContain('tabular-nums');
      expect(style['border-top-width']).toBe('1px');
      expect(style['pointer-events']).toBe('none');
      const t = TONES[theme];
      expectColor(style['background-color']!, t.chrome, 'メーターの面＝外枠の地（不透明）');
      expectColor(style['border-top-color']!, t.sep, 'メーターの縁＝区切り線');
      expectColor((await styleOf(page, '.fpsm-num', ['color'])).color!, t.chromeFg, 'メーターの数字＝外枠の文字');
      const box = (await meter.boundingBox())!, bar = (await page.locator('.native-status-bar').boundingBox())!, view = page.viewportSize()!;
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
      expect(view.width - (box.x + box.width)).toBeLessThanOrEqual(16);
      await page.screenshot({ path: join(SHOTS, `fps-meter-${theme}.png`) });
      await page.screenshot({ path: join(SHOTS, `fps-meter-${theme}-corner.png`), clip: { x: box.x - 160, y: box.y - 60, width: box.width + 168, height: box.height + 100 } });

      await page.keyboard.press('Meta+Comma');
      await settings.getByRole('checkbox', { name: 'FPS メーターを出す' }).click({ force: true });
      await page.keyboard.press('Escape');
      await expect(meter).toHaveCount(0);
    });
  }
});
