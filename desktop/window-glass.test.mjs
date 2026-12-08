import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

// 背景の透過（2026-12-01、.sdd/tl-contrast/DECISIONS.md の 2）。窓の作成オプション・切り替え・preload の口。
const {windowColorOptions, glassEnabled, glassSupported, themeSourceFor, applyWindowGlass, applyWindowTheme, GLASS_VIBRANCY, GLASS_BACKGROUND} = createRequire(import.meta.url)('./policy.cjs');
const origin = 'http://127.0.0.1:4173';

function fakeWindow() {
  const calls = [];
  const contents = {mainFrame: {url: origin + '/?project=a'}};
  const target = {webContents: contents, isDestroyed: () => false,
    setBackgroundColor: color => calls.push(['background', color]), setVibrancy: type => calls.push(['vibrancy', type])};
  return {target, calls, event: {sender: contents, senderFrame: contents.mainFrame}};
}

test('Mac だけ透過を使い、保存が無ければ入', () => {
  assert.equal(glassSupported('darwin'), true);
  for (const platform of ['win32', 'linux']) assert.equal(glassSupported(platform), false);
  assert.equal(glassEnabled(undefined, 'darwin'), true);
  assert.equal(glassEnabled(true, 'darwin'), true);
  assert.equal(glassEnabled(false, 'darwin'), false);
  assert.equal(glassEnabled(undefined, 'win32'), false);
  assert.equal(glassEnabled(true, 'linux'), false);
  assert.ok(['under-window', 'sidebar'].includes(GLASS_VIBRANCY));
});

test('窓の作成オプション: 透過の入は透明の下地＋vibrancy＋常にアクティブの素材、切は鋼の下地', () => {
  assert.deepEqual(windowColorOptions('dark', true, 'darwin'), {backgroundColor: '#00000000', vibrancy: GLASS_VIBRANCY, visualEffectState: 'active'});
  assert.deepEqual(windowColorOptions('light', true, 'darwin'), {backgroundColor: '#00000000', vibrancy: GLASS_VIBRANCY, visualEffectState: 'active'});
  // 切で始めても、後から setVibrancy で入れた時に素材が「非アクティブ」の灰色にならないよう visualEffectState は渡す。
  assert.deepEqual(windowColorOptions('dark', false, 'darwin'), {backgroundColor: '#020202', visualEffectState: 'active'});
  assert.deepEqual(windowColorOptions('light', false, 'win32'), {backgroundColor: '#cbcbcb'});
  assert.equal(GLASS_BACKGROUND, '#00000000');
});

test('素材の明暗はアプリの明暗に合わせ、「OS に合わせる」の時だけ system', () => {
  assert.equal(themeSourceFor('light', 'light'), 'light');
  assert.equal(themeSourceFor('dark', 'dark'), 'dark');
  assert.equal(themeSourceFor('light', 'system'), 'system');
  assert.equal(themeSourceFor('dark', undefined), 'dark');
});

test('設定の切り替えは再起動なしで vibrancy と下地を替える（自分の窓の編集画面からだけ）', () => {
  const {target, calls, event} = fakeWindow();
  assert.equal(applyWindowGlass(event, target, false, 'light', origin, 'darwin'), true);
  assert.equal(applyWindowGlass(event, target, true, 'light', origin, 'darwin'), true);
  assert.deepEqual(calls, [['vibrancy', null], ['background', '#cbcbcb'], ['vibrancy', GLASS_VIBRANCY], ['background', '#00000000']]);
  // Mac 以外・真偽でない値・別の生まれのページ・子の枠・壊れた窓からは替えない。
  assert.equal(applyWindowGlass(event, target, true, 'dark', origin, 'win32'), false);
  assert.equal(applyWindowGlass(event, target, 'yes', 'dark', origin, 'darwin'), false);
  assert.equal(applyWindowGlass({sender: target.webContents, senderFrame: {url: origin + '/'}}, target, true, 'dark', origin, 'darwin'), false);
  const foreign = {mainFrame: {url: 'https://example.test/'}};
  assert.equal(applyWindowGlass({sender: foreign, senderFrame: foreign.mainFrame}, {...target, webContents: foreign}, true, 'dark', origin, 'darwin'), false);
  assert.equal(applyWindowGlass(event, {...target, isDestroyed: () => true}, true, 'dark', origin, 'darwin'), false);
  assert.equal(calls.length, 4);
});

test('透過の入でテーマが変わっても下地は透明のまま', () => {
  const {target, calls, event} = fakeWindow();
  assert.equal(applyWindowTheme(event, target, 'light', origin, true), true);
  assert.equal(applyWindowTheme(event, target, 'dark', origin, false), true);
  assert.deepEqual(calls, [['background', '#00000000'], ['background', '#020202']]);
});

test('main.cjs は窓を作成オプションの決まりで作り、テーマと透過の知らせを受ける', async () => {
  const main = await readFile(new URL('./main.cjs', import.meta.url), 'utf8');
  assert.match(main, /new BrowserWindow\(\{[^)]*\.\.\.windowColorOptions\(windowLook\.theme,windowLook\.glass,process\.platform\)/);
  assert.match(main, /glassEnabled\(saved\.windowGlass, process\.platform\)/);
  assert.match(main, /ipcMain\.on\('harness-window-glass'/);
  assert.match(main, /applyWindowGlass\(event, window, glass, windowLook\.theme, origin, process\.platform\)/);
  assert.match(main, /nativeTheme\.themeSource = source/);
  assert.doesNotMatch(main, /transparent:\s*true/);
});

test('preload: 透過の口は Mac だけ出し、真偽だけを送る。テーマは設定のテーマも送る', async () => {
  const preload = await readFile(new URL('./preload.cjs', import.meta.url), 'utf8');
  const bridge = platform => {
    const sent = [];
    let exposed;
    runInNewContext(preload, {process: {argv: [], platform}, require: () => ({
      contextBridge: {exposeInMainWorld: (_name, value) => { exposed = value; }},
      webUtils: {getPathForFile: () => ''}, ipcRenderer: {send: (...args) => sent.push(args)},
    })});
    return {exposed, sent};
  };
  assert.equal(bridge('win32').exposed.setWindowGlass, undefined);
  assert.equal(bridge('linux').exposed.setWindowGlass, undefined);
  const mac = bridge('darwin');
  mac.exposed.setWindowGlass(true);
  mac.exposed.setWindowGlass('true');
  mac.exposed.setWindowTheme('light', 'system');
  mac.exposed.setWindowTheme('dark');
  mac.exposed.setWindowTheme('sepia', 'dark');
  assert.deepEqual(mac.sent, [['harness-window-glass', true], ['harness-window-glass', false], ['harness-window-theme', 'light', 'system'], ['harness-window-theme', 'dark', 'dark']]);
});
