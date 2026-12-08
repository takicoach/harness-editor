/** @vitest-environment jsdom */
// src/app/native/NativeSettings.test.tsx
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NativeSettingsPage as NativeSettings, type NativeSettingsPageProps as NativeSettingsProps } from './NativeSettings';
import { editNotesUiInstalled } from './editNotesUi';
import { trackLayoutInstalled } from './trackPlacement';
import { DEFAULT_PREFS } from '../layout/editorPrefs';

// 調べ物の提供元の節は開くと設定を読みに行く。試験では外へ出さず、返事を待ち続ける偽物にする。
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {}))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function props(extra: Partial<NativeSettingsProps> = {}): NativeSettingsProps {
  return { prefs: DEFAULT_PREFS, onPrefs: vi.fn(), themePreference: 'system' as const, onTheme: vi.fn(), onOpenShortcuts: vi.fn(), onOpenKeymapEditor: vi.fn(), onOpenHelp: vi.fn(), onClose: vi.fn(),
    panelLayout: 'standard', onPanelLayout: vi.fn(), ...extra };
}
function setup() {
  const p = props();
  return { p, view: render(<NativeSettings {...p} />) };
}

it('窓いっぱいの設定で、左に小見出しつきの節の一覧、右に節の見出しが並び、Esc で閉じる', () => {
  const { p, view } = setup();
  const dialog = view.getByRole('dialog', { name: '設定' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(dialog.classList.contains('nsp')).toBe(true);
  const nav = within(view.getByRole('navigation', { name: '設定の項目' }));
  expect(nav.getAllByRole('button').map(button => button.textContent)).toEqual(['編集に戻る', '表示', '知らせと音', 'AI', 'タイムライン', '再生', 'ショートカット', '素材置場', 'プラグイン', 'ヘルプ']);
  expect(view.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual(['表示', '知らせと音', 'AI', 'タイムライン', '再生', 'ショートカット', '素材置場', 'プラグイン', 'ヘルプ']);
  expect(document.activeElement).toBe(view.getByRole('searchbox', { name: '設定を検索' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(p.onClose).toHaveBeenCalled();
});

it('戻るボタンの文字は開いた場所で変わり、押すと閉じる', () => {
  const p = props({ backLabel: 'ホームに戻る' });
  const view = render(<NativeSettings {...p} />);
  fireEvent.click(view.getByRole('button', { name: 'ホームに戻る' }));
  expect(p.onClose).toHaveBeenCalledTimes(1);
  fireEvent.click(view.getByRole('button', { name: '閉じる' }));
  expect(p.onClose).toHaveBeenCalledTimes(2);
});

it('検索は名前と説明の部分一致で行と節を絞り、当たらない節は一覧でも押せない', () => {
  const view = render(<NativeSettings {...props()} />);
  const search = view.getByRole('searchbox', { name: '設定を検索' });
  fireEvent.change(search, { target: { value: 'スナップ' } });
  const timeline = view.getByRole('region', { name: 'タイムライン' });
  expect(timeline.hidden).toBe(false);
  expect((timeline.querySelector('[data-settings-row="snap"]') as HTMLElement).hidden).toBe(false);
  expect((timeline.querySelector('[data-settings-row="dock-layout"]') as HTMLElement).hidden).toBe(true);
  expect((document.querySelector('[data-settings-section="display"]') as HTMLElement).hidden).toBe(true);
  expect((view.getByRole('button', { name: '表示' }) as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByRole('button', { name: 'タイムライン' }).getAttribute('aria-current')).toBe(null);
  fireEvent.change(search, { target: { value: '吸い付き' } });
  expect((timeline.querySelector('[data-settings-row="snap"]') as HTMLElement).hidden).toBe(false);
  fireEvent.change(search, { target: { value: 'どこにもない言葉' } });
  expect(view.getByRole('status').textContent).toContain('当たる設定はありません');
});

it('検索の文字がある時の Esc は文字を消すだけで、次の Esc で閉じる', () => {
  const p = props();
  const view = render(<NativeSettings {...p} />);
  const search = view.getByRole('searchbox', { name: '設定を検索' }) as HTMLInputElement;
  fireEvent.change(search, { target: { value: 'テーマ' } });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(search.value).toBe('');
  expect(p.onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(p.onClose).toHaveBeenCalled();
});

it('行を指定して開くと、その行の操作に焦点を移して照らし、一覧はその節を選ぶ', () => {
  const view = render(<NativeSettings {...props({ target: { row: 'safe-area' } })} />);
  expect(document.activeElement).toBe(view.getByLabelText('セーフエリアを表示'));
  expect(view.getByRole('dialog', { name: '設定' }).getAttribute('data-flash-row')).toBe('safe-area');
  expect(view.getByRole('button', { name: '再生' }).getAttribute('aria-current')).toBe('true');
});

it('AI の節に印の出し方（ロゴ／文字）の項目は無い（各社のロゴは使わない）', () => {
  const view = render(<NativeSettings {...props()} />);
  const ai = within(view.getByRole('region', { name: 'AI' }));
  expect(ai.queryByRole('radiogroup', { name: 'AI の印' })).toBeNull();
  expect(ai.queryByRole('radio', { name: 'ロゴ' })).toBeNull();
  expect(view.container.querySelector('[data-settings-row="ai-mark"]')).toBeNull();
});

it('キーの一覧と変更を渡さない画面（ホーム）では押せず、編集画面で使えると出す', () => {
  const view = render(<NativeSettings {...props({ onOpenShortcuts: undefined, onOpenKeymapEditor: undefined, panelLayout: null })} />);
  expect((view.getByRole('button', { name: /すべてのキー/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((view.getByRole('button', { name: 'キーを変更' }) as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByRole('region', { name: 'ショートカット' }).textContent).toContain('編集画面で使えます');
});

it('「はじめの案内」は渡した時だけ出し、押すと閉じてから案内を出す', () => {
  const onOpenOnboarding = vi.fn(), p = props({ onOpenOnboarding });
  const view = render(<NativeSettings {...p} />);
  fireEvent.click(view.getByRole('button', { name: '案内を出す' }));
  expect(p.onClose).toHaveBeenCalled();
  expect(onOpenOnboarding).toHaveBeenCalled();
  cleanup();
  expect(render(<NativeSettings {...props()} />).queryByRole('button', { name: '案内を出す' })).toBeNull();
});

it('テーマ・密度・最高速度・操作音の変更がコールバックへ渡る', () => {
  const { p, view } = setup();
  fireEvent.click(view.getByRole('radio', { name: 'ダーク' })); expect(p.onTheme).toHaveBeenCalledWith('dark');
  fireEvent.click(view.getByRole('radio', { name: 'コンパクト' })); expect(p.onPrefs).toHaveBeenLastCalledWith({ ...DEFAULT_PREFS, density: 'compact' });
  fireEvent.click(view.getByRole('radio', { name: '4×' })); expect(p.onPrefs).toHaveBeenLastCalledWith({ ...DEFAULT_PREFS, shuttleMax: 4 });
  fireEvent.click(view.getByLabelText('操作音')); expect(p.onPrefs).toHaveBeenLastCalledWith({ ...DEFAULT_PREFS, sound: { enabled: false, kind: 'soft' } });
  fireEvent.click(view.getByLabelText('アニメーションを減らす')); expect(p.onPrefs).toHaveBeenLastCalledWith({ ...DEFAULT_PREFS, reduceMotion: true });
  fireEvent.click(view.getByRole('button', { name: /すべてのキー/ })); expect(p.onOpenShortcuts).toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: 'キーを変更' })); expect(p.onOpenKeymapEditor).toHaveBeenCalled();
});

it('タイムラインに配置とスナップ、再生にセーフエリアとJ/L速度を置く', () => {
  const view = render(<NativeSettings {...props()} />);
  const timeline=within(view.getByRole('region',{name:'タイムライン'}));
  const playback=within(view.getByRole('region',{name:'再生'}));
  expect(timeline.getByLabelText('スナップを最初から ON')).toBeTruthy();
  expect(timeline.getByRole('button',{name:'縦長'})).toBeTruthy();
  expect(playback.getByLabelText('セーフエリアを表示')).toBeTruthy();
  expect(playback.getByRole('radio',{name:'4×'})).toBeTruthy();
});

it('レイアウトの選択が親へ渡る', () => {
  const p = props();
  const view = render(<NativeSettings {...p} />);
  fireEvent.click(view.getByRole('button', { name: '縦長' }));
  expect(p.onPanelLayout).toHaveBeenCalledWith('tall-dock');
});

it('設定パネルの末尾にヘルプへの導線がある', () => {
  const p = props();
  const view = render(<NativeSettings {...p} />);
  fireEvent.click(view.getByRole('button', { name: '使い方を見る' }));
  expect(p.onOpenHelp).toHaveBeenCalled();
});

it('対応するデスクトップで版と状態を出し、設定の操作は確認を依頼する', async () => {
  const catalog = { available: true, management: true, restartRequired: true, candidates: [], installed: [
    { id: 'harness.pro', name: '機能パック', version: '1.2.0', previousVersion: '1.1.0', state: 'active' },
    { id: 'harness.telop', name: 'テロップパック', version: '2.0.0', state: 'incompatible' },
  ] };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: true, json: async () => url === '/api/paid-plugins' ? catalog : init?.method === 'POST' ? { requested: true } : {},
  }));
  vi.stubGlobal('fetch', fetch);
  const { view } = setup();
  const section = within(await view.findByRole('region', { name: 'プラグイン' }));
  expect(section.getByText('機能パック（版 1.2.0）')).toBeTruthy();
  expect(section.getByText('動いています')).toBeTruthy();
  expect(section.getByText('この版のアプリでは動かせません')).toBeTruthy();
  for (const [label, body] of [
    ['ファイルを選んで追加', { action: 'choose' }],
    ['機能パックを外す', { action: 'remove', pluginId: 'harness.pro', version: '1.2.0' }],
    ['機能パックを前の版に戻す', { action: 'rollback', pluginId: 'harness.pro', version: '1.2.0', previousVersion: '1.1.0' }],
  ] as const) {
    const button = section.getByRole('button', { name: label }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(fetch).toHaveBeenCalledWith('/api/paid-plugins/manage', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }));
  }
  expect(section.getByText('変更を使うには再起動してください')).toBeTruthy();
});

it('確認と保存が終わった版を再フォーカスなしで設定に出す', async () => {
  let requested = false, installed = false, waitingReads = 0;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => ({ ok: true, json: async () => {
    if (init?.method === 'POST') { requested = true; return { requested: true }; }
    if (url !== '/api/paid-plugins') return {};
    if (requested && !installed) waitingReads++;
    return { available: true, management: true, candidates: [], operationPending: requested && !installed,
      restartRequired: installed, installed: installed ? [{ id: 'harness.pro', name: '機能パック', version: '1.2.0', state: 'inactive' }] : [] };
  } }));
  vi.stubGlobal('fetch', fetch);
  const view = render(<NativeSettings {...props()} />);
  const choose = await view.findByRole('button', { name: 'ファイルを選んで追加' }) as HTMLButtonElement;
  fireEvent.click(choose);
  await waitFor(() => expect(waitingReads).toBeGreaterThanOrEqual(2));
  expect(choose.disabled).toBe(true);
  installed = true;
  expect(await view.findByText('機能パック（版 1.2.0）')).toBeTruthy();
  expect(await view.findByRole('button', { name: '再起動して使い始める' })).toBeTruthy();
});

it('ダウンロードの確認に失敗しても設定でファイルを選び直せる', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({
    available: true, management: true, candidates: [], discoveryFailed: true, installed: [],
  }) })));
  const view = render(<NativeSettings {...props()} />);
  expect(await view.findByText('ダウンロードを確認できませんでした')).toBeTruthy();
  expect(view.getByRole('button', { name: 'ファイルを選んで追加' })).toBeTruthy();
});

it('保存できない場合は設定から再起動を依頼しない', async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => ({ ok: true, json: async () => init?.method === 'POST' ? { requested: true }
    : { available: true, management: true, restartRequired: true, installed: [], candidates: [] } }));
  vi.stubGlobal('fetch', fetch);
  const beforePluginRestart = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const view = render(<NativeSettings {...props()} beforePluginRestart={beforePluginRestart} />);
  const button = await view.findByRole('button', { name: '再起動して使い始める' });
  fireEvent.click(button);
  expect((await view.findByRole('alert')).textContent).toBe('編集を保存できませんでした');
  expect(fetch.mock.calls.some(([url]) => url === '/api/paid-plugins/manage')).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/paid-plugins/manage', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ action: 'restart' }),
  })));
});

it('review モード（panelLayout=null）ではレイアウトを操作できない', () => {
  const view = render(<NativeSettings {...props({ panelLayout: null })} />);
  expect((view.getByRole('button', { name: '縦長' }) as HTMLButtonElement).disabled).toBe(true);
  expect((view.getByRole('button', { name: '全幅' }) as HTMLButtonElement).disabled).toBe(true);
});

it('「声で入力」は最初はオフで、切り替えるとこの Mac に保存される', () => {
  localStorage.removeItem('sme-voice-note-enabled');
  const view = render(<NativeSettings {...props()} />);
  const label = editNotesUiInstalled ? '声で入力（AI の端末・編集指示）' : '声で入力（AI の端末）';
  const voice = view.getByLabelText(label) as HTMLInputElement;
  expect(voice.checked).toBe(false);
  fireEvent.click(voice);
  expect(localStorage.getItem('sme-voice-note-enabled')).toBe('1');
  expect(voice.checked).toBe(true);
  fireEvent.click(voice);
  expect(localStorage.getItem('sme-voice-note-enabled')).toBe('0');
  localStorage.removeItem('sme-voice-note-enabled');
});

it('調べ物の提供元の設定は、見つかった時だけ AI の節に置く（無ければ行も出さない）', () => {
  const found = Object.keys(import.meta.glob('./*/researchSettings.tsx')).length;
  const view = render(<NativeSettings {...props()} />);
  const row = view.getByRole('region', { name: 'AI' }).querySelector('[data-settings-row="research"]');
  expect(!!row).toBe(found > 0);
});

it.skipIf(!trackLayoutInstalled)('「編集タブを出す」は既定で入。切ると明示の記録を、閉じずにこの Mac に保存する（0.9.0）', () => {
  localStorage.removeItem('sme-edit-style-v1');
  const { p, view } = setup();
  const section = view.getByRole('region', { name: 'タイムライン' });
  expect(section.textContent).toContain('トラックに並べて切る');
  expect(within(section).queryByRole('radiogroup', { name: '編集タブの配置' })).toBeNull();
  expect(within(section).queryByRole('checkbox', { name: 'プロモード' })).toBeNull();
  const pro = within(section).getByRole('checkbox', { name: '編集タブを出す' }) as HTMLInputElement;
  expect(pro.checked).toBe(true);
  expect(within(section).getByRole('checkbox', { name: 'Harness の追加表示を出さない' })).toBeTruthy();
  expect(view.getByRole('heading', { name: 'ボタンの並び' })).toBeTruthy();
  fireEvent.click(pro);
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toEqual({ v: 1, style: 'track', pro: false, editTab: { v: 1, shown: false, by: 'user' } });
  expect(pro.checked).toBe(false);
  expect(view.queryByRole('heading', { name: 'ボタンの並び' })).toBeNull();
  expect(p.onClose).not.toHaveBeenCalled();
  fireEvent.click(pro);
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toEqual({ v: 1, style: 'track', pro: true, editTab: { v: 1, shown: true, by: 'user' } });
  localStorage.removeItem('sme-edit-style-v1');
});

it.each(['track','track-only'])('配置部品がない時は %s の記録を保ち、配置の切替を出さない', style => {
  const saved = JSON.stringify({ v: 1, style });
  localStorage.setItem('sme-edit-style-v1', saved);
  const view = render(<NativeSettings {...props()} trackLayoutEnabled={false}/>);
  expect(view.queryByRole('radiogroup', {name:'編集タブの配置'})).toBeNull();
  expect(view.getByLabelText('スナップを最初から ON')).toBeTruthy();
  expect(localStorage.getItem('sme-edit-style-v1')).toBe(saved);
});

it('配置部品がない時はボタンの並びとリセットを隠し、同梱時に保存した並びを使える', () => {
  const key = 'sme-edit-style-v1';
  const saved = JSON.stringify({ v: 1, style: 'track', buttons: { tools: [{ id: 'remix', visible: false }] } });
  localStorage.setItem(key, saved);
  try {
    const p = props();
    const view = render(<NativeSettings {...p} trackLayoutEnabled={false} />);
    expect(view.queryByRole('heading', { name: 'ボタンの並び' })).toBeNull();
    expect(view.queryByRole('button', { name: '既定の並びに戻す' })).toBeNull();
    expect(localStorage.getItem(key)).toBe(saved);
    view.rerender(<NativeSettings {...p} trackLayoutEnabled />);
    expect(view.getByRole('heading', { name: 'ボタンの並び' })).toBeTruthy();
    expect(view.getByRole('button', { name: '既定の並びに戻す' })).toBeTruthy();
    expect(localStorage.getItem(key)).toBe(saved);
  } finally {
    localStorage.removeItem(key);
  }
});

it.skipIf(!trackLayoutInstalled)('プロモードの時だけ「Harness の追加表示を出さない」を出し、track と track-only を行き来する', () => {
  localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track","pro":true}');
  const { view } = setup();
  const section = view.getByRole('region', { name: 'タイムライン' });
  const pure = within(section).getByRole('checkbox', { name: 'Harness の追加表示を出さない' }) as HTMLInputElement;
  expect(pure.checked).toBe(false);
  fireEvent.click(pure);
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toEqual({ v: 1, style: 'track-only', pro: true });
  expect(pure.checked).toBe(true);
  expect(section.textContent).toContain('「カットした部分」の行を隠し、トラック名は段を広げた時だけ出します');
  fireEvent.click(pure);
  expect(JSON.parse(localStorage.getItem('sme-edit-style-v1')!)).toEqual({ v: 1, style: 'track', pro: true });
  localStorage.removeItem('sme-edit-style-v1');
});

it('注記がある時（編集タブが追加の編集配置）は、右パネル・タイムラインの選択を見せたまま操作できず、理由を出す', () => {
  const p = props({ panelLayout: 'tall-dock', panelLayoutNote: '編集タブはトラック配置で並びが決まっています。右パネル・タイムラインの並びは仕上げタブで選べます。' });
  const view = render(<NativeSettings {...p} />);
  const display = view.getByRole('region', { name: 'タイムライン' });
  const dock = within(display).getByRole('group', { name: '右パネル' });
  expect((within(dock).getByRole('button', { name: '縦長' }) as HTMLButtonElement).disabled).toBe(true);
  expect(within(dock).getByRole('button', { name: '縦長' }).getAttribute('aria-current')).toBe('page');
  expect(display.textContent).toContain('編集タブはトラック配置で並びが決まっています');
  for (const group of [dock, within(display).getByRole('group', { name: 'タイムライン' })]) {
    const ids = (group.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map(id => document.getElementById(id)?.textContent).join(' ')).toContain('編集タブはトラック配置で並びが決まっています');
  }
  fireEvent.click(within(dock).getByRole('button', { name: 'ふつう' }));
  expect(p.onPanelLayout).not.toHaveBeenCalled();
});

it('注記が無ければ出さない', () => {
  const view = render(<NativeSettings {...props()} />);
  expect(view.queryByText(/トラック配置で並びが決まっています/)).toBeNull();
});

it.skipIf(!trackLayoutInstalled)('プロモードから対応する項目を開くときも設定画面を保つ', () => {
  const { p, view } = setup();
  fireEvent.click(view.getByRole('button', { name: '編集タブの使い方を見る' }));
  expect(p.onOpenHelp).toHaveBeenCalledWith('layout');
  expect(p.onClose).not.toHaveBeenCalled();
  view.rerender(<NativeSettings {...p} covered />);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(p.onClose).not.toHaveBeenCalled();
});

it('背景を透かす: Mac のデスクトップ版（口がある時）だけ表示に出し、切り替えをこの Mac に保存する。無い時は行も検索も出さない', () => {
  localStorage.removeItem('sme-window-glass');
  const plain = render(<NativeSettings {...props()} />);
  expect(plain.container.querySelector('[data-settings-row="window-glass"]')).toBeNull();
  fireEvent.change(plain.getByRole('searchbox', { name: '設定を検索' }), { target: { value: '透かす' } });
  expect(plain.getByRole('status').textContent).toContain('当たる設定はありません');
  cleanup();

  vi.stubGlobal('harnessDesktop', { getPathForFile: () => '', setWindowGlass: vi.fn() });
  const view = render(<NativeSettings {...props()} />);
  const display = within(view.getByRole('region', { name: '表示' }));
  const toggle = display.getByRole('checkbox', { name: '背景を透かす' }) as HTMLInputElement;
  expect(toggle.checked).toBe(true); // 既定は入
  fireEvent.click(toggle);
  expect(localStorage.getItem('sme-window-glass')).toBe('0');
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(localStorage.getItem('sme-window-glass')).toBe('1');
  localStorage.removeItem('sme-window-glass');
});

it('FPS メーターを出す: 表示の節に出し（どの環境でも）、既定は切、切り替えをこの Mac に保存する。検索でも当たる', () => {
  localStorage.removeItem('sme-fps-meter');
  const view = render(<NativeSettings {...props()} />);
  const display = within(view.getByRole('region', { name: '表示' }));
  const toggle = display.getByRole('checkbox', { name: 'FPS メーターを出す' }) as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  expect(localStorage.getItem('sme-fps-meter')).toBe('1');
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  expect(localStorage.getItem('sme-fps-meter')).toBe('0');
  fireEvent.change(view.getByRole('searchbox', { name: '設定を検索' }), { target: { value: 'コマ' } });
  expect(view.container.querySelector('[data-settings-row="fps-meter"]:not([hidden])')).not.toBeNull();
  localStorage.removeItem('sme-fps-meter');
});
