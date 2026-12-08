import { describe, expect, it } from 'vitest';
import { setupItemUsable, type SetupItem, type SetupItemId, type SetupStatus } from '../../shared/aiSetup';
import { preferredTool, setupView, type SetupView } from './aiSetupModel';

const LABELS: Record<SetupItemId, string> = { node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
type Over = Partial<Pick<SetupItem, 'state' | 'detail' | 'installable' | 'login' | 'loginJob'>>;

/** 7 項目の状態。既定は「前 4 つ ok・AI は入っていない」（Mac のアプリの最初）。 */
function status(over: Partial<Record<SetupItemId, Over>> = {}): SetupStatus {
  const items = (Object.keys(LABELS) as SetupItemId[]).map((id): SetupItem => {
    const ai = id === 'claude' || id === 'codex' || id === 'antigravity';
    // Antigravity は自動で入れられず、ログインは AI タブに任せる（実際の status.ts と同じ形）。
    return {
      id, label: LABELS[id], detail: null,
      state: ai ? 'missing' : 'ok',
      installable: id === 'chrome' || (ai && id !== 'antigravity'),
      ...(ai ? { login: 'unknown' as const } : {}),
      ...(id === 'antigravity' ? { loginInTab: true } : {}),
      ...over[id],
    };
  });
  return { items, ready: items.some(setupItemUsable) };
}
const flags = (over: Partial<Parameters<typeof setupView>[1]> = {}) => ({ started: false, wantsLogin: false, ...over });
const rowTexts = (view: SetupView) => view.rows.map(r => [r.name, r.text]);
const loginTexts = (view: SetupView) => view.loginRows.map(r => [r.name, r.text]);

describe('5 つの場面の文言（文言の表と一字一句同じ）', () => {
  it('最初（Mac のアプリ: 前 4 つ ok・AI 2 つ missing）', () => {
    const view = setupView(status(), flags());
    expect(view).toMatchObject({ step: 'start', title: 'AI の準備', lead: 'ボタンを押すと、足りない物を自動で入れます。', canSkip: true, hint: null });
    expect(view.primary).toEqual({ label: '準備を始める', action: 'run', enabled: true });
    expect(rowTexts(view)).toEqual([
      ['Node.js', '入っています'], ['ffmpeg', '入っています'], ['Chrome（書き出し用）', '入っています'],
      ['harness-editor コマンド', '入っています'], ['Claude Code', 'これから入れます'], ['Codex', 'これから入れます'],
      // 自動で入れられない Antigravity は失敗の印にせず、入れ方を下に出す。
      ['Antigravity', '使う時だけ入れます'],
    ]);
    expect(view.rows.map(r => r.tone)).toEqual(['ok', 'ok', 'ok', 'ok', 'wait', 'wait', 'wait']);
    expect(view.rows[6]).toMatchObject({ id: 'antigravity', canRetry: false });
    expect(view.loginRows).toEqual([]);
  });

  it('入れている途中', () => {
    const view = setupView(status({ claude: { state: 'installing' }, codex: { state: 'installing' } }), flags({ started: true }));
    expect(view).toMatchObject({ step: 'installing', title: 'AI の準備', lead: 'AI に編集を頼むための部品を入れます。数分かかります。' });
    expect(view.primary).toEqual({ label: '準備しています…', action: 'run', enabled: false });
    expect(view.rows.slice(4).map(r => [r.text, r.tone])).toEqual([['入れています…', 'run'], ['入れています…', 'run'], ['使う時だけ入れます', 'wait']]);
  });

  it('押した直後（まだ導入中に変わっていない）も「準備しています…」で、ボタンを押せない', () => {
    const view = setupView(status(), flags({ started: true }));
    expect(view.step).toBe('installing');
    expect(view.primary.enabled).toBe(false);
  });

  it('片方が失敗: 「次へ（ログイン）」と、失敗した行に「やり直す」', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed', detail: '最新版を調べられませんでした。通信を確かめてください' } }),
      flags({ started: true, seenInstalling: ['claude', 'codex'] }));
    expect(view).toMatchObject({ title: 'AI の準備', lead: '片方が入らなくても、もう片方で先へ進めます。' });
    expect(view.primary).toEqual({ label: '次へ（ログイン）', action: 'next', enabled: true });
    expect(view.rows.slice(4).map(r => [r.name, r.text, r.tone, r.canRetry])).toEqual([
      ['Claude Code', '入りました（最新版）', 'ok', false], ['Codex', '入りませんでした', 'fail', true], ['Antigravity', '使う時だけ入れます', 'wait', false],
    ]);
    expect(view.rows[5]!.detail).toBe('最新版を調べられませんでした。通信を確かめてください');
  });

  it('ログイン待ち: 行ごとに「ログインする」、「編集を始める」は押せない', () => {
    const s = status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'missing' } });
    const view = setupView(s, flags());
    expect(view).toMatchObject({ step: 'login', title: 'ログイン', lead: '契約のある方だけで始められます。もう片方は後からでも足せます。', hint: 'どちらか 1 つにログインすると押せます' });
    expect(view.primary).toEqual({ label: '編集を始める', action: 'finish', enabled: false });
    expect(loginTexts(view)).toEqual([['Claude（Claude の有料プラン）', 'ログインはまだ'], ['Codex（ChatGPT の有料プラン）', 'ログインはまだ'], ['Antigravity（Google のアカウント）', 'まだ入っていません']]);
    expect(view.loginRows.slice(0, 2).every(r => r.canLogin && r.tone === 'wait' && r.url === null)).toBe(true);
    // 入っていない Antigravity は、ログインも入れるもできない（公式の手順で入れてもらう）。
    expect(view.loginRows[2]).toMatchObject({ tool: 'antigravity', canLogin: false, canInstall: false, tone: 'wait' });
    expect(view.rows).toEqual([]);
  });

  it('完了（片方だけログイン）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'ok' } }), flags({ wantsLogin: true }));
    expect(view).toMatchObject({ step: 'done', title: '準備ができました', lead: 'Codex で AI に頼めます。Claude は後からログインできます。', canSkip: false, hint: null });
    expect(view.primary).toEqual({ label: '編集を始める', action: 'finish', enabled: true });
    expect(loginTexts(view)).toEqual([['Claude（Claude の有料プラン）', 'ログインはまだ'], ['Codex（ChatGPT の有料プラン）', 'ログインできました'], ['Antigravity（Google のアカウント）', 'まだ入っていません']]);
  });
});

describe('場面の決め方', () => {
  it('全部そろっていれば最初から完了（両方ログイン済み）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'ok' }, codex: { state: 'ok', login: 'ok' } }), flags());
    expect(view.step).toBe('done');
    expect(view.lead).toBe('Claude と Codex で AI に頼めます。');
    expect(view.loginRows.map(r => [r.text, r.tone, r.canLogin])).toEqual([['ログインできました', 'ok', false], ['ログインできました', 'ok', false], ['まだ入っていません', 'wait', false]]);
  });

  it('片方だけ入っていて（もう片方は入っていない）始める前 → 「準備を始める」から（契約がもう片方の人が、入れられずに止まらないように）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' } }), flags());
    expect(view.step).toBe('start');
    expect(view.primary).toEqual({ label: '準備を始める', action: 'run', enabled: true });
    expect(rowTexts(view).slice(4)).toEqual([['Claude Code', '入っています'], ['Codex', 'これから入れます'], ['Antigravity', '使う時だけ入れます']]);
  });

  it('片方が古い（もう片方は入っている）始める前 → 「準備を始める」から', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'outdated' } }), flags());
    expect(view.step).toBe('start');
  });

  it('ログインの場面: 入っていない方の行に「入れる」が出る（ログインはできない）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed', detail: 'x' } }), flags({ started: true, wantsLogin: true }));
    expect(view.step).toBe('login');
    expect(view.loginRows.map(r => [r.tool, r.text, r.canLogin, r.canInstall])).toEqual([['claude', 'ログインはまだ', true, false], ['codex', 'まだ入っていません', false, true], ['antigravity', 'まだ入っていません', false, false]]);
  });

  it('完了の場面: 入っていない方は後から入れられる（片方にログイン済みなら、入れる事を強いない）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'ok' } }), flags());
    expect(view.step).toBe('done');
    expect(view.lead).toBe('Claude で AI に頼めます。');
    expect(view.loginRows.map(r => [r.tool, r.text, r.canInstall])).toEqual([['claude', 'ログインできました', false], ['codex', 'まだ入っていません', true], ['antigravity', 'まだ入っていません', false]]);
  });

  it('ZIP 版で ffmpeg が無い: 入れられない・直し方を行に出す・先へは進める', () => {
    const detail = 'ffmpeg が見つかりません。setup をもう一度実行してください';
    const s = status({ ffmpeg: { state: 'missing', installable: false, detail } });
    const start = setupView(s, flags());
    expect(start.rows[1]).toMatchObject({ id: 'ffmpeg', tone: 'fail', text: detail, canRetry: false });
    expect(start.primary.enabled).toBe(true);
    const after = setupView(status({ ffmpeg: { state: 'missing', installable: false, detail }, claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'missing' } }), flags({ started: true }));
    expect(after.step).toBe('login');
  });

  it('両方失敗: 「準備を始める」に戻り、やり直せる', () => {
    const view = setupView(status({ claude: { state: 'failed', detail: 'x' }, codex: { state: 'failed', detail: 'y' } }), flags({ started: true }));
    expect(view.step).toBe('start');
    expect(view.primary).toEqual({ label: '準備を始める', action: 'run', enabled: true });
    expect(view.rows.slice(4).map(r => [r.text, r.canRetry])).toEqual([['入りませんでした', true], ['入りませんでした', true], ['使う時だけ入れます', false]]);
  });

  it('片方が失敗でも「次へ」の後はログインへ', () => {
    const s = status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed' } });
    expect(setupView(s, flags({ started: true, wantsLogin: true })).step).toBe('login');
  });

  it('Chrome を入れている間は導入中。入った Chrome は「入りました」', () => {
    expect(setupView(status({ chrome: { state: 'installing' }, claude: { state: 'ok', login: 'ok' } }), flags({ started: true })).step).toBe('installing');
    const view = setupView(status({ claude: { state: 'installing' } }), flags({ started: true, seenInstalling: ['chrome', 'claude'] }));
    expect(view.rows[2]!.text).toBe('入りました');
  });

  it('入っていた道具は「入っています」のまま（この画面で入れた物だけ「入りました（最新版）」）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'failed' } }), flags({ started: true }));
    expect(view.rows[4]!.text).toBe('入っています');
  });

  it('ログイン中の行に URL。待っている間は「ログインする」を押せない', () => {
    const url = 'https://auth.openai.com/oauth/authorize?x=1';
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'missing', loginJob: { phase: 'waiting', url } } }), flags());
    expect(view.loginRows[1]).toMatchObject({ tool: 'codex', tone: 'run', text: 'ブラウザでログインしてください…', canLogin: false, url });
    expect(view.loginRows[0]).toMatchObject({ canLogin: true, url: null });
  });

  it('ログインに失敗した行は理由を出して、もう一度押せる', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing', loginJob: { phase: 'failed', url: null, error: 'ログインを確かめられませんでした。もう一度お試しください' } } }), flags());
    expect(view.loginRows[0]).toMatchObject({ tone: 'fail', text: 'ログインを確かめられませんでした。もう一度お試しください', canLogin: true });
  });

  it('もう片方が入っていなくても、ログインを待っている間はログインの場面に留まる（開き直しても進み具合を隠さない）', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing', loginJob: { phase: 'waiting', url: null } } }), flags());
    expect(view.step).toBe('login');
    expect(view.loginRows.map(r => [r.tool, r.canLogin, r.canInstall])).toEqual([['claude', false, false], ['codex', false, true], ['antigravity', false, false]]);
  });

  it('Antigravity だけが入っている: ログインは AI タブに任せるので、この画面ではボタンを出さずに完了できる', () => {
    const view = setupView(status({ claude: { state: 'failed', detail: 'x' }, codex: { state: 'failed', detail: 'y' }, antigravity: { state: 'ok' } }), flags({ started: true, wantsLogin: true }));
    expect(view.step).toBe('done');
    expect(view.lead).toBe('Antigravity で AI に頼めます。');
    expect(view.loginRows[2]).toMatchObject({ tool: 'antigravity', tone: 'ok', text: 'AI タブで起動すると、ログインの案内が出ます', canLogin: false, canInstall: false });
  });

  it('Antigravity の行の下に、入れ方（公式の手順）を出す', () => {
    const detail = 'まだ入っていません。使う時は Antigravity の公式の手順で入れてください';
    expect(setupView(status({ antigravity: { detail } }), flags()).rows[6]).toMatchObject({ text: '使う時だけ入れます', detail });
  });

  it('ログインを AI タブに任せる道具でも、ログインが切れていると分かっていれば使える物に数えない', () => {
    const view = setupView(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'missing' }, antigravity: { state: 'ok', login: 'missing' } }), flags());
    expect(view.step).toBe('login');
    expect(view.loginRows[2]).toMatchObject({ tool: 'antigravity', canLogin: false, tone: 'wait' });
  });

  it('状態をまだ読めていない時は、最初の場面でボタンを押せない', () => {
    const view = setupView(null, flags());
    expect(view.step).toBe('start');
    expect(view.primary.enabled).toBe(false);
    expect(view.rows).toEqual([]);
  });
});

describe('preferredTool', () => {
  const both = status({ claude: { state: 'ok', login: 'ok' }, codex: { state: 'ok', login: 'ok' } });
  it('ログインできた方。両方なら今の選択、無ければ claude。どちらも無ければ null', () => {
    expect(preferredTool(status({ claude: { state: 'ok', login: 'missing' }, codex: { state: 'ok', login: 'ok' } }), 'claude')).toBe('codex');
    expect(preferredTool(status({ claude: { state: 'ok', login: 'ok' }, codex: { state: 'ok', login: 'missing' } }), 'codex')).toBe('claude');
    expect(preferredTool(both, 'codex')).toBe('codex');
    expect(preferredTool(both, null)).toBe('claude');
    expect(preferredTool(status(), 'codex')).toBeNull();
  });
  it('3 つのうち使える物が複数で、今の選択が使えなければ claude、claude も使えなければ並びの先頭', () => {
    const codexAndAgy = status({ codex: { state: 'ok', login: 'ok' }, antigravity: { state: 'ok' } });
    expect(preferredTool(codexAndAgy, 'claude')).toBe('codex');
    expect(preferredTool(codexAndAgy, 'antigravity')).toBe('antigravity');
    const all = status({ claude: { state: 'ok', login: 'ok' }, codex: { state: 'ok', login: 'ok' }, antigravity: { state: 'ok' } });
    expect(preferredTool(all, null)).toBe('claude');
  });
});
