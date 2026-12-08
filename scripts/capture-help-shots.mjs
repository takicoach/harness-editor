/**
 * 現行 UI のヘルプ画像を実画面から収録する。
 * npm run docs:help-shots [-- home save ...]
 * 一時デモ案件・空きポート・専用キャッシュで起動し、全対象が成功してから PNG を更新する。
 * AI の導入状態だけは未導入の検証用応答に固定し、製品UIで描画する。端末起動は遮断する。
 */
import { chromium, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(REPO, 'src/app/help/img');
const DEMO_PROJECT = 'サンプル作品A';
const DEMO_COPY = 'サンプル作品B';
const FFMPEG_BIN = process.env.HARNESS_FFMPEG ?? process.env.SUPERMOVIE_FFMPEG ?? 'ffmpeg';
let base, demoClip;

function makeDemoClip(work) {
  const output = join(work, 'sample-video.mp4');
  // 実写素材を撮影に使うと、顔や実案件の情報が公開画像へ写る。
  execFileSync(FFMPEG_BIN, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=540x960:rate=60:duration=20',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '32', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', '-movflags', '+faststart', output,
  ]);
  return output;
}

function buildDemoRoot(work) {
  const root = join(work, 'projects'), project = join(root, DEMO_PROJECT);
  cpSync(join(REPO, 'src/server/__fixtures__/sample-project'), project, { recursive: true });
  rmSync(join(project, '.sme'), { recursive: true, force: true });
  rmSync(join(project, '.harness'), { recursive: true, force: true });
  rmSync(join(project, 'cut-baseline.json'), { force: true });
  cpSync(demoClip, join(project, 'public/main.mp4'));
  // sample-project の sample.png は画像デコードをしないテスト用のテキスト。
  // レビューで再生できるよう、デモ動画から実際のPNGを取り出してから移行する。
  execFileSync(FFMPEG_BIN, [
    '-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', demoClip,
    '-frames:v', '1', '-vf', 'scale=360:-1', join(project, 'public/images/sample.png'),
  ]);
  const config = join(project, 'src/videoConfig.ts');
  writeFileSync(config, readFileSync(config, 'utf8').replace('DURATION_FRAMES = 12000', 'DURATION_FRAMES = 1200'));
  writeFileSync(join(project, 'project-config.json'), JSON.stringify({ format: 'short', resolution: { width: 1080, height: 1920 }, fps: 60, durationFrames: 1200, sourceVideo: 'main.mp4' }));
  writeFileSync(join(project, 'src/cutData.ts'), 'export const cutData = [{id:1,originalStart:0,originalEnd:1200,playbackStart:0,playbackEnd:1200}];');
  writeFileSync(join(project, 'src/テロップテンプレート/telopData.ts'), `export const telopData = [
    {id:1,startFrame:0,endFrame:300,text:'ゆる素振りで体をほぐす',template:1,style:'emphasis',animation:'none'},
    {id:2,startFrame:330,endFrame:660,text:'力を抜いて振ってみましょう',template:2,animation:'none'},
    {id:3,startFrame:690,endFrame:1140,text:'リズムよく繰り返します',template:1,animation:'none'}
  ];`);
  cpSync(project, join(root, DEMO_COPY), { recursive: true });
  return root;
}

async function home(page) {
  await page.goto(base);
  await page.locator('.home-card', { hasText: DEMO_PROJECT }).waitFor();
}

async function openProject(page) {
  await home(page);
  await page.locator('.home-card', { hasText: DEMO_PROJECT }).click();
  await expect(page.getByRole('button', { name: '編集を始める', exact: true }).or(page.locator('.native-timeline-panel'))).toBeVisible({ timeout: 30000 });
  const migrate = page.getByRole('button', { name: '編集を始める', exact: true });
  if (await migrate.isVisible()) await migrate.click();
  await page.locator('.native-timeline-panel').waitFor({ timeout: 60000 });
  // 案件は仕上げタブで開く（記録の無い案件は仕上げで開く。0.9.0 から編集タブは既定で出す）。新しく使い始める人と同じ仕上げタブで撮る。
  await expect(page.getByRole('group', { name: 'モード', exact: true }).getByRole('button', { name: '仕上げ', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.native-save-state')).not.toContainText('処理中', { timeout: 30000 });
  // 挿入画像のある1.5秒でも描画を確認する。3秒だけでは壊れた画像を見逃す。
  await page.getByRole('slider', { name: 'シークバー' }).fill('90');
  const insertedImage = page.frameLocator('iframe[data-native-preview]').locator('img').first();
  await insertedImage.waitFor({ timeout: 30000 });
  await insertedImage.evaluate(img => img.decode());
  await expect(page.locator('.native-preview-status[role="alert"]')).toHaveCount(0);
  // このデモ MP4 の先頭 PTS は 0.016 秒。映像のある3秒地点を実UIで選んで収録する。
  await page.getByRole('slider', { name: 'シークバー' }).fill('180');
  await page.locator('iframe[data-native-preview]').waitFor();
  await page.frameLocator('iframe[data-native-preview]').locator('[data-sme-kind=telop]').first().waitFor({ timeout: 30000 });
  // 文字の折り返しと下段トラックの欠けを避け、実UIのパネル境界で表示領域を広げる。
  for (let i = 0; i < 6; i++) await page.getByRole('separator', { name: '設定パネルのサイズ' }).press('ArrowLeft');
  for (let i = 0; i < 7; i++) await page.getByRole('separator', { name: 'タイムラインパネルのサイズ' }).press('ArrowUp');
}

/**
 * トラック配置の図鑑の画像（track-*）。プロモードを入れた人の編集タブ（トラック配置）を全画面で撮る（2026-11-29 段 6）。
 * 撮る前に記録を置く: プロモード入・トラック配置・案内の帯は見た扱い。
 */
async function openTrackEditor(page) {
  await page.setViewportSize({ width: 1470, height: 980 });
  await page.addInitScript(() => {
    localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track","pro":true}');
    localStorage.setItem('sme-pro-mode-intro-v1', '{"v":1,"shown":true}');
    localStorage.setItem('sme-edit-style-intro-v1', '{"v":1,"shown":true}');
  });
  // 試料の案件は旧い形式から移した案件で、移したクリップは速度を変えられない（旧案件の挿入方式）。新しく使い始める人と同じく、
  // ホームの「動画を作成する」で試料の動画から作った案件で撮る。作るのは最初の 1 回だけで、以後はその案件を開く。
  await home(page);
  if (!trackProjectMade) {
    await page.locator('[data-testid=home-create-file]').setInputFiles(demoClip);
    await page.locator('.home-create-dialog').waitFor();
    await page.locator('.home-create-name').fill(TRACK_PROJECT);
    await page.getByTestId('home-create-copy').check();
    await page.locator('.home-create-dialog').getByRole('button', { name: '作成' }).click();
    trackProjectMade = true;
  } else await page.locator('.home-card', { hasText: TRACK_PROJECT }).click();
  await page.waitForURL(/\?project=/, { timeout: 180000 });
  await page.locator('.native-timeline-panel').waitFor({ timeout: 60000 });
  await page.getByRole('group', { name: 'モード', exact: true }).getByRole('button', { name: '編集', exact: true }).click();
  await expect(page.locator('main.native-workspace')).toHaveAttribute('data-panel-layout', 'track');
  await expect(page.locator('.native-save-state')).not.toContainText('処理中', { timeout: 30000 });
  // トラック配置は素材プレビューにもシークバーがある。プログラムモニターの方で 3 秒へ送る。
  await page.getByRole('region', { name: 'プログラムモニター', exact: true }).getByRole('slider', { name: 'シークバー' }).fill('180');
}
const TRACK_PROJECT = 'サンプル作品C';
let trackProjectMade = false;
// 作った案件の動画は「sample-video.mp4」、音声は「sample-video.mp4 原音」。動画は「原音」を含まない方。
const trackClip = (page, name) => name === 'video'
  ? page.locator('[data-native-clip-id]', { hasText: 'sample-video', hasNotText: '原音' }).first()
  : page.locator('[data-native-clip-id]', { hasText: name }).first();
async function clickTrackClip(page, name, options = {}) {
  const target = trackClip(page, name);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error(`クリップ ${name} が見えません`);
  // page.mouse.click は修飾キーの指定を受け付けない（黙って無視する）。キーを押し下げてから押す。
  const { modifiers = [], ...rest } = options;
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(box.x + Math.min(box.width / 2, 60), box.y + Math.min(12, box.height / 2), rest);
  for (const key of modifiers) await page.keyboard.up(key);
}
async function pickTrackTool(page, slot, name) {
  const tools = page.getByRole('radiogroup', { name: '工具', exact: true });
  const current = tools.getByRole('radio', { name, exact: true });
  if (await current.count()) { await current.click(); return; }
  await tools.locator(`[data-tool-slot="${slot}"]`).click({ button: 'right' });
  await page.getByRole('menu', { name: '関連する道具', exact: true }).getByRole('menuitemradio', { name, exact: true }).click();
}
const fullPage = page => ({ clip: { x: 0, y: 0, ...page.viewportSize() } });

async function clipAround(page, locators, pad = 16) {
  const boxes = [];
  for (const locator of locators) {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    if (!box) throw new Error('収録範囲を取得できません');
    boxes.push(box);
  }
  const vp = page.viewportSize();
  const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map(b => b.y)) - pad);
  return { clip: { x, y, width: Math.min(vp.width, Math.max(...boxes.map(b => b.x + b.width)) + pad) - x,
    height: Math.min(vp.height, Math.max(...boxes.map(b => b.y + b.height)) + pad) - y } };
}

const SHOTS = {
  async home(page) {
    await page.setViewportSize({ width: 1200, height: 760 }); await home(page);
    return clipAround(page, [page.locator('.home-head'), ...await page.locator('.home-card').all()]);
  },
  async board(page) {
    await page.setViewportSize({ width: 1600, height: 760 });
    await home(page); await page.locator('.home-view-btn', { hasText: '進行ボード' }).click();
    return page.locator('.home');
  },
  async create(page) {
    await home(page); await page.locator('[data-testid=home-create-file]').setInputFiles(demoClip);
    await page.locator('.home-create-name').fill('サンプル作品C');
    return page.locator('.home-create-dialog');
  },
  async 'track-import'(page) {
    await home(page);
    return page.getByRole('region', { name: 'Track から読み込む', exact: true });
  },
  async mcp(page) {
    await openProject(page); await page.locator('.native-activity-ai').click();
    await page.getByRole('button', { name: 'インストール', exact: true }).waitFor();
    return clipAround(page, [page.locator('.native-activity-ai'), page.locator('.clt-tools'), page.locator('.clt .hint')]);
  },
  async 'ai-tab'(page) {
    await openProject(page);
    return clipAround(page, [page.locator('.native-activity-bar'), page.locator('.native-dock-title')]);
  },
  async 'ai-modes'(page) {
    await openProject(page); await page.getByRole('button', { name: 'AIの作業', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toContainText('読み込み中', { timeout: 20000 });
    return page.getByRole('dialog');
  },
  async materials(page) {
    await openProject(page); await page.getByRole('tab', { name: '素材', exact: true }).click();
    await page.locator('.native-asset-row').first().hover();
    return clipAround(page, [page.locator('.native-library .native-column-head'), page.locator('.native-material-content > .native-library-hint').last()]);
  },
  async timeline(page) { await openProject(page); return page.locator('.native-timeline-panel'); },
  async 'add-button'(page) {
    await openProject(page); await page.getByRole('button', { name: '図形', exact: true }).click();
    return clipAround(page, [...await page.locator('.native-add-bar > button').all(), page.getByRole('menu', { name: '図形の種類' })], 24);
  },
  async telop(page) {
    await openProject(page); await page.getByRole('tab', { name: '字幕一覧', exact: true }).click();
    for (let i = 0; i < 7; i++) await page.getByRole('separator', { name: 'タイムラインパネルのサイズ' }).press('ArrowDown');
    return page.locator('.native-right-dock');
  },
  async trash(page) {
    await page.setViewportSize({ width: 1200, height: 760 }); await home(page);
    const card = page.locator('.home-card', { hasText: DEMO_COPY });
    await card.hover(); await card.getByRole('button', { name: 'ゴミ箱へ移動', exact: true }).click();
    await page.getByRole('dialog', { name: '削除確認' }).getByRole('button', { name: 'ゴミ箱へ移動', exact: true }).click();
    await expect(card).toHaveCount(0);
    await page.getByRole('button', { name: 'ゴミ箱', exact: true }).click();
    await page.getByRole('button', { name: '復元', exact: true }).waitFor();
    return clipAround(page, [page.locator('.home-head'), page.locator('.trash-view .home-card')]);
  },
  async save(page) {
    await openProject(page);
    return clipAround(page, [page.locator('.native-header-left')]); // 保存は題名の横（添削 F2）
  },
  async render(page) {
    await openProject(page); await page.getByRole('button', { name: '書き出し', exact: true }).click();
    return page.getByRole('region', { name: '動画の書き出し' });
  },
  async 'track-context'(page) {
    await openTrackEditor(page); await clickTrackClip(page, 'video', { button: 'right' });
    await page.getByRole('menu').getByRole('menuitem', { name: '速度と長さを変更', exact: true }).waitFor();
    return fullPage(page);
  },
  async 'track-speed'(page) {
    await openTrackEditor(page); await clickTrackClip(page, 'video', { button: 'right' });
    const item = page.getByRole('menu').getByRole('menuitem', { name: '速度と長さを変更', exact: true });
    await expect(item).toBeEnabled();
    await item.evaluate(button => button.focus({ preventScroll: true })); await page.keyboard.press('Enter');
    const speed = page.getByRole('dialog', { name: 'クリップの速度と長さ', exact: true });
    await speed.getByRole('textbox', { name: '速度（%）', exact: true }).fill('125');
    await speed.getByRole('checkbox', { name: '逆再生', exact: true }).check();
    return fullPage(page);
  },


  async 'track-panels'(page) {
    await openTrackEditor(page);
    await page.getByRole('tab', { name: 'エフェクト', exact: true }).click();
    await page.getByRole('tab', { name: 'ミキサー', exact: true }).click();
    await page.getByRole('tabpanel', { name: 'ミキサー', exact: true }).waitFor();
    return fullPage(page);
  },

  async 'track-color'(page) {
    await openTrackEditor(page); await clickTrackClip(page, 'video');
    await page.getByRole('tab', { name: '調整', exact: true }).click();
    const curves = page.getByRole('group', { name: '色のカーブ' });
    if (!await curves.isVisible()) await page.getByText('カーブ', { exact: true }).first().click();
    await curves.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await expect(curves.getByRole('img', { name: '明るさのカーブ' })).toBeVisible();
    return fullPage(page);
  },
  async 'track-workspace'(page) {
    await openTrackEditor(page); await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'作業画面',exact:true}).click();await page.getByRole('menuitem',{name:'作業画面を管理…',exact:true}).click();
    await page.getByRole('dialog', { name: '作業画面', exact: true }).waitFor();
    return fullPage(page);
  },
  async 'track-volume'(page) {
    await openTrackEditor(page);
    // 点を足すと音量の線は区間に分かれるので、線で探したクリップは ID で指し直す。
    const audioId = await page.locator('[data-native-clip-id]').filter({ has: page.locator('.native-ptl-volume[data-volume-grab]') }).first().getAttribute('data-native-clip-id');
    const audio = page.locator(`[data-native-clip-id="${audioId}"]`);
    await audio.click();
    const volume = audio.locator('.native-ptl-volume[data-volume-grab]');
    const box = await volume.boundingBox();
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await volume.click({ modifiers: [mod], position: { x: Math.floor(box.width / 4), y: 4 } });
    const points = audio.getByRole('button', { name: /音量の点/ });
    await expect(points).toHaveCount(1);
    const segment = audio.locator('.native-ptl-volume-segment').last(), segmentBox = await segment.boundingBox();
    await segment.click({ modifiers: [mod], position: { x: Math.floor(segmentBox.width / 3), y: 4 } });
    await expect(points).toHaveCount(2);
    const second = await points.last().boundingBox();
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2); await page.mouse.down();
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2 + 14, { steps: 6 }); await page.mouse.up();
    await expect(page.locator('.native-save-state')).not.toContainText('処理中', { timeout: 30000 });
    return fullPage(page);
  },
  async 'track-compound'(page) {
    // 映像と連動する原音は 1 組として数える。まとめるには別のクリップが 2 つ要るので、「＋ 追加」でテロップを置き、動画とテロップを選ぶ。
    await openTrackEditor(page);
    await page.locator('.native-timeline-toolbar').getByRole('button', { name: '追加', exact: true }).click();
    await page.getByRole('menu', { name: '追加', exact: true }).getByRole('menuitem', { name: 'テロップ', exact: true }).click();
    const telop = page.locator('[data-native-clip-id]', { hasText: 'テキスト' }).first();
    await expect(telop).toBeVisible();
    await expect(page.locator('.native-save-state')).not.toContainText('処理中', { timeout: 30000 });
    await page.keyboard.press('Escape');
    await clickTrackClip(page, 'video'); await clickTrackClip(page, 'テキスト', { modifiers: ['Shift'] });
    await clickTrackClip(page, 'テキスト', { button: 'right' });
    await expect(page.getByRole('menu').getByRole('menuitem', { name: 'まとめクリップにする', exact: true })).toBeEnabled();
    return fullPage(page);
  },

  async 'track-masks'(page) {
    await openTrackEditor(page); await clickTrackClip(page, 'video');
    await pickTrackTool(page, 'mask', '楕円で切り抜く');
    const stage = await page.locator('.native-preview-stage').boundingBox();
    await page.mouse.move(stage.x + stage.width * .2, stage.y + stage.height * .2); await page.mouse.down();
    await page.mouse.move(stage.x + stage.width * .8, stage.y + stage.height * .8, { steps: 10 }); await page.mouse.up();
    await expect(page.locator('.native-save-state')).not.toContainText('処理中', { timeout: 30000 });
    return fullPage(page);
  },
  async layout(page) {
    await openProject(page); await page.getByRole('button',{name:'その他',exact:true}).click();await page.getByRole('menuitem',{name:'設定',exact:true}).click();
    return page.getByRole('dialog', { name: '設定', exact: true });
  },
};

async function main() {
  const only = process.argv.slice(2);
  if (only.some(id => !Object.hasOwn(SHOTS, id))) throw new Error(`不明な項目: ${only.filter(id => !Object.hasOwn(SHOTS, id)).join(', ')}`);
  const targets = only.length ? only : Object.keys(SHOTS);
  const work = mkdtempSync(join(tmpdir(), 'harness-help-'));
  console.log(`収録作業フォルダ: ${work}`);
  let server, browser;
  try {
    demoClip = makeDemoClip(work);
    process.env.HARNESS_PROJECT_ROOT = buildDemoRoot(work);
    process.env.HARNESS_LEARNING_HOME = join(work, 'learning');
    process.env.HARNESS_PREFERENCE_TEST_FIXTURE = '1';
    process.env.SME_NO_OPEN = '1'; process.env.SME_TUTORIAL = '0';
    const { createServer } = await import('vite');
    server = await createServer({ root: REPO, cacheDir: join(work, 'vite-cache'), server: { host: '127.0.0.1', port: 0, open: false } });
    await server.listen();
    base = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.HARNESS_CHROMIUM });
    for (const id of targets) {
      console.log(`▶ 収録中: ${id}`);
      const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
      // 現行検出器はPATH以外も探すため、PATHを隠す旧手順では実CLIが起動してしまう。
      await context.route('**/api/ai/tools*', route => route.fulfill({ json: {
        tools: ['claude', 'codex', 'antigravity'].map(id => ({ id, label: { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }[id],
          installed: false, versionOk: false, installable: id === 'claude', path: null, source: null, status: 'missing' })),
        current: null, notes: [],
      } }));
      await context.route('**/api/pty/**', route => route.abort());
      // 「AI の準備」（初回の全画面・ホームの入口・AI タブの案内）が読む状態を固定する。この Mac に入っている道具や
      // ログインの状態が画像に写らないように、また本物の道具を調べに行かないように、両方まだ入っていない状態で返す。
      await context.route('**/api/setup/status', route => route.fulfill({ json: {
        items: [
          { id: 'node', label: 'Node.js', state: 'ok', detail: null, installable: false },
          { id: 'ffmpeg', label: 'ffmpeg', state: 'ok', detail: null, installable: false },
          { id: 'chrome', label: 'Chrome（書き出し用）', state: 'ok', detail: null, installable: true },
          { id: 'cli', label: 'harness-editor コマンド', state: 'ok', detail: null, installable: false },
          { id: 'claude', label: 'Claude Code', state: 'missing', detail: null, installable: true, login: 'unknown' },
          { id: 'codex', label: 'Codex', state: 'missing', detail: null, installable: true, login: 'unknown' },
          { id: 'antigravity', label: 'Antigravity', state: 'missing', detail: null, installable: false, login: 'unknown' },
        ],
        ready: false,
      } }));
      await context.route('**/api/setup/run', route => route.abort());
      await context.route('**/api/setup/login*', route => route.abort());
      await context.addInitScript(() => {
        localStorage.setItem('sme-theme', 'dark');
        localStorage.setItem('sme-tutorial-done', new Date().toISOString());
        // 初回の「AI の準備」の全画面（計画 B2b）を出さない（SME_TUTORIAL=0 でも出ないが、記録でも止める）。
        localStorage.setItem('harness-ai-setup-seen-v1', '{"v":1,"seen":true}');
        localStorage.setItem('harness-onboarding-done-v1', '{"v":1,"done":true}');
      });
      const page = await context.newPage(); page.setDefaultTimeout(30000);
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/pty/')) errors.push('収録中に端末起動が要求されました'); });
      try {
        const target = await SHOTS[id](page);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(500);
        // 実画面の保存先表示は残しつつ、一時作業フォルダの実パスを架空の例に置く。
        await page.locator('.home-card-path, .trash-card-path').evaluateAll(nodes => {
          for (const node of nodes) {
            const label = node.classList.contains('trash-card-path') ? '元の保存先' : '保存先';
            node.textContent = `${label}: サンプル用フォルダ`;
            node.setAttribute('title', 'サンプル用フォルダ');
          }
        });
        if ((await page.locator('body').innerText()).includes(work)) throw new Error('撮影画面に一時作業フォルダの実パスが残っています');
        const options = { path: join(work, `${id}.png`), animations: 'disabled' };
        if ('clip' in target) await page.screenshot({ ...options, clip: target.clip });
        else await target.screenshot(options);
        if (errors.length) throw new Error(errors.join('\n'));
      } catch (error) {
        await page.screenshot({ path: join(work, `${id}-failure.png`), fullPage: true });
        writeFileSync(join(work, `${id}-failure.txt`), await page.locator('body').innerText());
        throw error;
      } finally { await context.close(); }
      console.log(`  ✓ ${id}.png`);
    }
    mkdirSync(OUT_DIR, { recursive: true });
    for (const id of targets) cpSync(join(work, `${id}.png`), join(OUT_DIR, `${id}.png`));
    console.log(`${targets.length} 項目の画像を更新しました。`);
  } finally {
    await browser?.close(); await server?.close();
    // 失敗時の画像・ログも次の調査に使えるよう一時フォルダに残す。
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
