import { addButton, pickAdd } from './native-tool-helpers';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES_ROOT, removeTempProject } from './helpers';
import { shotDir } from './shotDir';
import type { SequenceDocument } from '../src/core/sequence/model';

/**
 * 画面の見た目と表示の保持の契約を、今の編集画面（native）で確かめる（2026-10-15）。
 * 旧画面の visual-audit・main-video-layout:43・color-grade:150・motion:20・smoke:1632/1646 は旧プレイヤー待ちで退役した
 * （docs/reports/2026-10-15-legacy-player-spec-coverage.md §3 の低）。ここでは native に実ブラウザの検査が無かった部分だけを書く:
 * - 主要画面の撮影検品（明暗 × 編集／仕上げ）: 主要領域が中身を持ち、横にはみ出さず、id が重複せず、右の設定欄が枠内
 * - 字幕に選んだ動きが保存・再読込後も選択中
 * - 右パネルの縦長／全幅の切り替えが画面の並びに効き、再読込後も残る
 * - （単体だけで担保していたものの実ブラウザ版）自分の保存で外部変更の知らせを出さない・図形の追加メニューが Esc／外側のクリックで閉じる
 *
 * カラーホイール（ColorWheelControls の .color-wheel-values）は、既定の右パネル幅（約 296px。画面の幅に依らない）で数値欄が
 * 幅 80px に固定されて収まらず、設定欄が横に約 13px スクロールし、スライダーが幅 0 に潰れていた（2026-10-15 に修正）。その回帰もここで見る。
 *
 * 案件は sample-project の動画（映像＋原音）から新形式で API で作る（tests/native-save-contracts.spec.ts と同じ）。
 * 書き出し・文字起こし・AI タブは使わないので default project（並列）で走る。
 */

const SHOTS = shotDir('native-view');

interface SessionState { document: SequenceDocument; dirty: boolean; savedRevision: number; externalChange?: unknown }

async function session(page: Page, id: string): Promise<SessionState> {
  const response = await page.request.post(`/api/sequence/session?id=${encodeURIComponent(id)}`, { data: {} });
  expect(response.status()).toBe(200);
  return response.json() as Promise<SessionState>;
}
function storedDocument(dir: string): SequenceDocument {
  return (JSON.parse(readFileSync(join(dir, '.harness', 'project.v2.json'), 'utf8')) as { document: SequenceDocument }).document;
}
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
async function waitEditorReady(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: '再生', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.native-save-state')).not.toHaveText('処理中…');
}
async function openNative(page: Page, id: string): Promise<void> {
  await page.goto(`/?project=${encodeURIComponent(id)}`);
  await waitEditorReady(page);
}
async function chooseMode(page: Page, label: '編集' | '仕上げ'): Promise<void> {
  const button = page.getByRole('group', { name: 'モード' }).getByRole('button', { name: label, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}
async function showProperties(page: Page): Promise<void> {
  const tab = page.getByRole('tablist', { name: '右パネル', exact: true }).getByRole('tab', { name: '調整', exact: true });
  // 右端の縦タブ（O7）は、選んでいるタブを押すと右欄を畳む。選んでいない時だけ押す。
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}
/** 設定欄の群（見た目・動き・時間など）を開く。クリップを選ぶと既定の群以外は畳まれる。 */
async function openGroup(page: Page, group: string): Promise<void> {
  const button = page.locator(`.native-inspector-section[data-group="${group}"]>h3>button`);
  await expect(button).toHaveCount(1);
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}
async function rect(locator: Locator): Promise<{ left: number; right: number; top: number; bottom: number; width: number; height: number }> {
  return locator.evaluate(element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; });
}

for (const theme of ['light', 'dark'] as const) {
  for (const mode of ['編集', '仕上げ'] as const) {
    test(`主要画面（${mode}・${theme}）は主要領域が中身を持って描かれ、横にはみ出さず、id が重複せず、右の設定欄が枠内に収まる`, async ({ page }) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(value => localStorage.setItem('sme-theme', value), theme);
      const project = await createNativeProject(page, `native-visual-${theme}`);
      try {
        await openNative(page, project.id);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await chooseMode(page, mode);
        const sequence = (await session(page, project.id)).document;
        const video = sequence.clips.find(clip => clip.content.kind === 'video');
        const audio = sequence.clips.find(clip => clip.content.kind === 'audio');
        expect(video, '作った案件に映像クリップがある').toBeDefined();
        expect(audio, '作った案件に音声クリップがある').toBeDefined();
        // 映像を選んで右の設定欄を出し、群（見た目・配置・動き・時間）をすべて開く。
        // カラーの欄は「見た目」の中にあり、旧 color-grade:150 の「色の設定欄が枠内」もここで見る。
        await page.locator(`[data-native-clip-id="${video!.id}"]`).first().click();
        await showProperties(page);
        for (const group of ['look', 'place', 'motion', 'time']) await openGroup(page, group);
        const brightness = page.getByRole('spinbutton', { name: '明るさ', exact: true });
        await expect(brightness).toHaveCount(1);
        await brightness.scrollIntoViewIfNeeded({ timeout: 10_000 });
        await expect(brightness).toBeVisible();

        // 存在検査: プレビューが映像を描き終え、タイムラインに映像と音声のクリップがあり、右パネルが面積を持つ。
        const stage = page.locator('.native-preview-stage');
        await expect(page.locator('.native-preview-status')).toHaveCount(0, { timeout: 30_000 });
        const stageBox = await rect(stage);
        // sample-project の動画は縦長なので、幅と高さはそれぞれ 100px を下限にする（1280×720 で幅は約 139px）。
        expect(stageBox.width).toBeGreaterThan(100);
        expect(stageBox.height).toBeGreaterThan(100);
        // プレビューは iframe の中に描く。今の版の文書を描き終え、その中に映像クリップがある。
        const preview = stage.locator('iframe[data-native-preview]');
        await expect(preview).toHaveAttribute('data-native-revision', String(sequence.revision), { timeout: 30_000 });
        await expect(page.frameLocator('.native-preview-stage iframe[data-native-preview]').locator(`[data-native-clip="${video!.id}"]`)).toHaveCount(1);
        const timeline = page.locator('.native-timeline-panel');
        await expect(timeline.locator(`[data-native-clip-id="${video!.id}"]`).first()).toBeVisible();
        await expect(timeline.locator(`[data-native-clip-id="${audio!.id}"]`).first()).toBeVisible();
        const dock = page.locator('.native-right-dock');
        const dockBox = await rect(dock);
        expect(dockBox.width).toBeGreaterThan(200);
        expect(dockBox.height).toBeGreaterThan(200);

        // 横にはみ出さない。
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(over, `横に ${over}px はみ出している`).toBeLessThanOrEqual(1);
        // id が重複しない（label[for] や aria-controls が別の要素を指してしまう）。
        const duplicates = await page.evaluate(() => {
          const seen = new Map<string, number>();
          for (const element of Array.from(document.querySelectorAll('[id]'))) seen.set(element.id, (seen.get(element.id) ?? 0) + 1);
          return [...seen].filter(([, count]) => count > 1).map(([id, count]) => `${id}×${count}`);
        });
        expect(duplicates).toEqual([]);
        // 右の設定欄の入力・ボタンが右パネルの枠（設定欄はその見える幅）から横にはみ出さず、設定欄に横スクロールが出ない。
        const outside = await dock.evaluate(host => {
          const frame = host.getBoundingClientRect(), found: string[] = [];
          const scroller = host.querySelector<HTMLElement>('.native-inspector-host');
          if (!scroller) return { count: 0, found: ['設定欄（.native-inspector-host）が無い'] };
          if (scroller.scrollLeft !== 0) found.push(`設定欄が横に ${scroller.scrollLeft}px ずれている`);
          if (scroller.scrollWidth > scroller.clientWidth + 1) found.push(`設定欄に横スクロール ${scroller.scrollWidth}>${scroller.clientWidth}`);
          const outer = scroller.getBoundingClientRect(), visible = { left: outer.left + scroller.clientLeft, right: outer.left + scroller.clientLeft + scroller.clientWidth };
          let count = 0;
          for (const control of Array.from(host.querySelectorAll<HTMLElement>('input, select, textarea, button, [role="slider"]'))) {
            const r = control.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || getComputedStyle(control).visibility === 'hidden') continue;
            count += 1;
            const box = scroller.contains(control) ? visible : frame;
            if (r.left < box.left - 1 || r.right > box.right + 1) found.push(`${control.getAttribute('aria-label') ?? control.textContent?.trim().slice(0, 20) ?? control.tagName}: ${Math.round(r.left)}〜${Math.round(r.right)}（枠 ${Math.round(box.left)}〜${Math.round(box.right)}）`);
          }
          return { count, found };
        });
        expect(outside.count, '右パネルに入力・ボタンが無い').toBeGreaterThan(10);
        expect(outside.found).toEqual([]);
        // カラーホイールの 9 本（3 つの輪 × 3 項目）のスライダーが、つまんで動かせる幅を持つ（潰れて幅 0 にならない）。
        const wheelSliders = await dock.locator('.color-wheels input[type="range"]').evaluateAll(sliders => sliders.map(slider => Math.round(slider.getBoundingClientRect().width)));
        expect(wheelSliders, 'カラーホイールのスライダーの数').toHaveLength(9);
        expect(Math.min(...wheelSliders), `カラーホイールのスライダーの幅 ${wheelSliders.join(',')}`).toBeGreaterThanOrEqual(60);
        await page.screenshot({ path: join(SHOTS, `${mode === '編集' ? 'edit' : 'finish'}-${theme}.png`), animations: 'disabled' });
        expect(errors).toEqual([]);
      } finally {
        await page.goto('about:blank').catch(() => undefined);
        removeTempProject(project.dir);
      }
    });
  }
}

test('字幕に選んだ動きは、保存・再読込後も選択中のまま', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const config = await page.request.get('/api/config');
  expect(((await config.json()) as { autoSaveDefaultEnabled?: boolean }).autoSaveDefaultEnabled, '自動保存に助けられて残ったのではないこと').toBe(false);
  const project = await createNativeProject(page, 'native-motion-keep');
  try {
    await openNative(page, project.id);
    await pickAdd(page,'テロップ');
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    const caption = (await session(page, project.id)).document.clips.find(clip => clip.content.kind === 'telop');
    expect(caption, '足した字幕がある').toBeDefined();
    const animationOf = (document: SequenceDocument) => {
      const clip = document.clips.find(item => item.id === caption!.id);
      return clip?.content.kind === 'telop' ? (clip.content.data as { animation?: string }).animation ?? 'none' : undefined;
    };
    expect(animationOf((await session(page, project.id)).document)).toBe('none');

    const catalog = async () => {
      await page.locator(`[data-native-clip-id="${caption!.id}"]`).first().click();
      await showProperties(page);
      await openGroup(page, 'content');
      const section = page.locator('.native-inspector-section[data-setting="animation-list"]');
      await expect(section).toHaveCount(1);
      return section;
    };
    const card = (name: string) => page.getByRole('group', { name: 'アニメーション', exact: true })
      .locator('.native-animation-card', { has: page.locator('.native-animation-name', { hasText: new RegExp(`^${name}$`) }) });

    const section = await catalog();
    await expect(section.locator('.native-inspector-section-summary')).toHaveText('なし');
    await section.locator('h3>button').click();
    await expect(card('なし')).toHaveAttribute('aria-pressed', 'true');
    await expect(card('スライド')).toBeEnabled();
    await expect(card('スライド')).toHaveAttribute('aria-pressed', 'false');
    await card('スライド').click();
    await expect(card('スライド')).toHaveAttribute('aria-pressed', 'true');
    await expect(card('なし')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => animationOf((await session(page, project.id)).document)).toBe('slideIn');
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    expect(animationOf(storedDocument(project.dir))).toBe('slideIn');

    await page.reload();
    await waitEditorReady(page);
    const reopened = await catalog();
    // 畳んだ見出しの要約と、開いたカードの選択の両方で「スライド」が選ばれている。
    await expect(reopened.locator('.native-inspector-section-summary')).toHaveText('スライド');
    await reopened.locator('h3>button').click();
    await expect(card('スライド')).toHaveAttribute('aria-pressed', 'true');
    await expect(card('なし')).toHaveAttribute('aria-pressed', 'false');
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('右パネルを縦長にすると画面の並びが変わって再読込後も残り、タイムラインを全幅に戻すと元の並びになる', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const project = await createNativeProject(page, 'native-panel-layout');
  try {
    await openNative(page, project.id);
    // 並びを選べるのは仕上げタブ（2026-11-29 段 5: 編集タブはトラック配置で並びが決まっている）。
    await chooseMode(page, '仕上げ');
    const workspace = page.locator('main.native-workspace');
    const timeline = page.locator('.native-timeline-panel'), dock = page.locator('.native-right-dock');
    /** 全幅: タイムラインが右パネルの下まで伸び、右パネルはタイムラインの上で終わる。縦長: その逆。 */
    const expectArrangement = async (layout: 'standard' | 'tall-dock') => {
      await expect(workspace).toHaveAttribute('data-panel-layout', layout);
      await expect.poll(async () => {
        const [t, d] = [await rect(timeline), await rect(dock)];
        // 存在検査: 両方が面積を持つ（畳まれた・未描画の要素同士を比べない）。
        if (t.width < 200 || t.height < 80 || d.width < 200 || d.height < 200) return 'missing';
        if (layout === 'standard') return Math.abs(t.right - d.right) < 8 && d.bottom <= t.top + 8 ? 'standard' : `t=${JSON.stringify(t)} d=${JSON.stringify(d)}`;
        return t.right <= d.left + 2 && Math.abs(d.bottom - t.bottom) < 8 ? 'tall-dock' : `t=${JSON.stringify(t)} d=${JSON.stringify(d)}`;
      }).toBe(layout);
    };
    const settings = async () => {
      await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
      const dialog = page.getByRole('dialog', { name: '設定' });
      await expect(dialog).toBeVisible();
      return dialog;
    };
    // 仕上げの既定は縦長。いったん「ふつう」にして、そこから縦長を選ぶ。
    await expectArrangement('tall-dock');
    let dialog = await settings();
    await dialog.getByRole('group', { name: '右パネル', exact: true }).getByRole('button', { name: 'ふつう', exact: true }).click();
    await expectArrangement('standard');
    await dialog.getByRole('group', { name: '右パネル', exact: true }).getByRole('button', { name: '縦長', exact: true }).click();
    await expectArrangement('tall-dock');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await waitEditorReady(page);
    await expect(page.getByRole('group', { name: 'モード' }).getByRole('button', { name: '仕上げ', exact: true })).toHaveAttribute('aria-current', 'page');
    await expectArrangement('tall-dock');

    dialog = await settings();
    await dialog.getByRole('group', { name: 'タイムライン', exact: true }).getByRole('button', { name: '全幅', exact: true }).click();
    await expectArrangement('standard');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.reload();
    await waitEditorReady(page);
    await expectArrangement('standard');
    expect(errors).toEqual([]);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('自分で保存しても「外部で編集データが変更されました」の知らせは出ない', async ({ page }) => {
  test.setTimeout(120_000);
  const config = await page.request.get('/api/config');
  expect(((await config.json()) as { autoSaveDefaultEnabled?: boolean }).autoSaveDefaultEnabled).toBe(false);
  const project = await createNativeProject(page, 'native-own-save');
  try {
    await openNative(page, project.id);
    // 画面は 1.5 秒ごとに状態を確かめ（/session/status）、外部の書き込みを見つけると知らせる。保存の後にその確認が返った時刻を記録する。
    const polls: number[] = [];
    page.on('response', response => { if (response.url().includes('/api/sequence/session/status')) polls.push(Date.now()); });
    await pickAdd(page,'テロップ');
    await expect(page.locator('.native-save-state')).toHaveText('未保存の変更');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    const savedAt = Date.now();
    // 存在検査: 保存の後に確認が 2 回以上返った（＝外部変更と取り違える機会が実際にあった）。
    await expect.poll(() => polls.filter(time => time > savedAt).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole('alert').filter({ hasText: '外部で編集データが変更されました' })).toHaveCount(0);
    const state = await session(page, project.id);
    expect(state.externalChange).toBeUndefined();
    expect(state.dirty).toBe(false);
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});

test('図形の追加メニューは Esc と外側のクリックで閉じ、Esc の後は「図形」ボタンに戻る', async ({ page }) => {
  test.setTimeout(120_000);
  const project = await createNativeProject(page, 'native-add-menu');
  try {
    await openNative(page, project.id);
    const before = (await session(page, project.id)).document;
    const trigger = await addButton(page,'図形');
    const menu = page.getByRole('menu', { name: '図形の種類', exact: true });

    await pickAdd(page,'図形');
    await expect(menu).toBeVisible();
    expect(await menu.getByRole('menuitem').count(), 'メニューに図形の種類が並ぶ').toBeGreaterThan(1);
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await pickAdd(page,'図形');
    await expect(menu).toBeVisible();
    // 外側（タイムラインの見出し「シーケンス」）を押すと閉じる。
    await page.locator('.native-timeline-toolbar strong', { hasText: 'シーケンス' }).click();
    await expect(menu).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // 閉じただけで図形は増えていない。
    const after = await session(page, project.id);
    expect(after.document.clips.length).toBe(before.clips.length);
    expect(after.dirty).toBe(false);
  } finally {
    await page.goto('about:blank').catch(() => undefined);
    removeTempProject(project.dir);
  }
});
