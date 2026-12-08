/**
 * 「AI の準備」の見せ方を決める純粋な関数（計画 B2a Task 2・設計 6 節）。
 * サーバーの状態（/api/setup/status）と利用者の操作の印（押したか）だけから、見出し・説明・行・ボタンを決める。
 * 文言はモックで本人に見せた物（計画の「文言」の表）と一字一句同じにする。画面の部品（AiSetupPanel）は描くだけ。
 */
import { setupItemUsable, type LoginJobStatus, type SetupItem, type SetupItemId, type SetupStatus } from '../../shared/aiSetup';
import { AI_TOOL_IDS, type AiToolId } from '../../shared/aiToolId';

export type SetupStep = 'start' | 'installing' | 'login' | 'done';
export type RowTone = 'ok' | 'wait' | 'run' | 'fail';
export interface SetupRowView {
  id: SetupItemId; name: string; tone: RowTone; text: string; canRetry: boolean;
  /** 失敗の理由など、行の下に小さく出す 1 行（無ければ null）。 */
  detail: string | null;
}
export interface LoginRowView {
  tool: AiTool; name: string; tone: RowTone; text: string; canLogin: boolean; url: string | null;
  /** まだ入っていない道具の行: 「入れる」を出す（ログインはできない）。 */
  canInstall: boolean;
}
export interface SetupView {
  step: SetupStep; title: string; lead: string;
  rows: SetupRowView[]; loginRows: LoginRowView[];
  primary: { label: string; action: 'run' | 'next' | 'finish'; enabled: boolean };
  /** 「どちらか 1 つにログインすると押せます」など。 */
  hint: string | null;
  /** 「あとでやる」を出すか。 */
  canSkip: boolean;
}
export interface SetupFlags {
  /** 利用者が「準備を始める」を押したか。 */
  started: boolean;
  /** 「次へ（ログイン）」を押したか。 */
  wantsLogin: boolean;
  /**
   * この画面を開いてから「入れています」になった項目。入った後の文言を「入りました」にするかを分ける
   * （前から入っていた物まで「入りました（最新版）」と出すと、入れていない物を入れたと言ってしまう）。
   */
  seenInstalling?: readonly SetupItemId[];
}

type AiTool = AiToolId;
const AI_TOOLS: readonly AiTool[] = AI_TOOL_IDS;

const ROW_NAMES: Record<SetupItemId, string> = {
  node: 'Node.js', ffmpeg: 'ffmpeg', chrome: 'Chrome（書き出し用）', cli: 'harness-editor コマンド', claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity',
};
const LOGIN_NAMES: Record<AiTool, string> = { claude: 'Claude（Claude の有料プラン）', codex: 'Codex（ChatGPT の有料プラン）', antigravity: 'Antigravity（Google のアカウント）' };
/** 完了の説明に入れる短い名前。 */
const SHORT_NAMES: Record<AiTool, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

export const SETUP_TEXT = {
  title: 'AI の準備',
  loginTitle: 'ログイン',
  doneTitle: '準備ができました',
  leadStart: 'ボタンを押すと、足りない物を自動で入れます。',
  leadInstalling: 'AI に編集を頼むための部品を入れます。数分かかります。',
  leadPartial: '片方が入らなくても、もう片方で先へ進めます。',
  leadLogin: '契約のある方だけで始められます。もう片方は後からでも足せます。',
  run: '準備を始める',
  running: '準備しています…',
  next: '次へ（ログイン）',
  finish: '編集を始める',
  skip: 'あとでやる',
  retry: 'やり直す',
  login: 'ログインする',
  hintLogin: 'どちらか 1 つにログインすると押せます',
  rowOk: '入っています',
  rowWait: 'これから入れます',
  rowRun: '入れています…',
  rowInstalledLatest: '入りました（最新版）',
  rowFailed: '入りませんでした',
  loginWait: 'ログインはまだ',
  loginRun: 'ブラウザでログインしてください…',
  loginOk: 'ログインできました',
  // ここから下は表に無かった場面の文言（同じ調子で足した）。
  rowInstalled: '入りました',
  rowMissing: '入っていません',
  browserLink: 'ブラウザが開かない時はこちら',
  cancelLogin: 'やめる',
  loginNotInstalled: 'まだ入っていません',
  install: '入れる',
  // ログインを AI タブの端末に任せる道具（Antigravity）。この画面からはログインできず、確かめもできない。
  loginInTab: 'AI タブで起動すると、ログインの案内が出ます',
  // この画面から入れられない AI の道具（Antigravity）。入れなくても先へ進める。
  rowManualAi: '使う時だけ入れます',
  // 初回の自動表示（全画面）だけで、見出しの上に出す 1 行（計画 B2b）。
  firstRunEyebrow: 'はじめに、AI の準備をします',
} as const;

const isAi = (id: SetupItemId): id is AiTool => (AI_TOOLS as readonly string[]).includes(id);
const loggedIn = setupItemUsable;

function rowView(item: SetupItem, flags: SetupFlags): SetupRowView {
  const base = { id: item.id, name: ROW_NAMES[item.id], canRetry: false, detail: null };
  const seen = flags.seenInstalling?.includes(item.id) ?? false;
  switch (item.state) {
    case 'ok':
      // Chrome は版を固定して入れるので「最新版」とは言わない。
      return { ...base, tone: 'ok', text: !seen ? SETUP_TEXT.rowOk : isAi(item.id) ? SETUP_TEXT.rowInstalledLatest : SETUP_TEXT.rowInstalled };
    case 'installing':
      return { ...base, tone: 'run', text: SETUP_TEXT.rowRun };
    case 'failed':
      // 入れられない項目（同梱の CLI など）の失敗は、やり直しても直らないので、直し方（detail）を本文に出す。
      return item.installable
        ? { ...base, tone: 'fail', text: SETUP_TEXT.rowFailed, canRetry: true, detail: item.detail }
        : { ...base, tone: 'fail', text: item.detail ?? SETUP_TEXT.rowFailed };
    case 'missing':
    case 'outdated':
      // ZIP 版の ffmpeg のように、この画面から入れられない物は直し方を出す（先へは進める）。
      if (item.installable) return { ...base, tone: 'wait', text: SETUP_TEXT.rowWait };
      // 入れられない AI の道具（Antigravity）は無くても困らないので、失敗の印にはせず、入れ方を下に小さく出す。
      if (isAi(item.id)) return { ...base, tone: 'wait', text: SETUP_TEXT.rowManualAi, detail: item.detail };
      return { ...base, tone: 'fail', text: item.detail ?? SETUP_TEXT.rowMissing };
  }
}

function loginRowView(tool: AiTool, item: SetupItem): LoginRowView {
  const job: LoginJobStatus | undefined = item.loginJob;
  const base = { tool, name: LOGIN_NAMES[tool], url: null, canInstall: false };
  // まだ入っていない（入らなかった・古い）道具: ログインはできないので、この行から入れられるようにする。
  if (item.state !== 'ok') return { ...base, tone: 'wait', text: SETUP_TEXT.loginNotInstalled, canLogin: false, canInstall: item.installable };
  if (item.login === 'ok') return { ...base, tone: 'ok', text: SETUP_TEXT.loginOk, canLogin: false };
  // ログインを AI タブに任せる道具: この画面のボタンは出さない（押しても始められない）。
  // ログインが切れていると分かっている時（今は確かめる命令が無いので起きない）は「まだ」の印にして、使える物に数えない（setupItemUsable）。
  if (item.loginInTab === true) return { ...base, tone: item.login === 'missing' ? 'wait' : 'ok', text: SETUP_TEXT.loginInTab, canLogin: false };
  if (job?.phase === 'waiting') return { ...base, tone: 'run', text: SETUP_TEXT.loginRun, canLogin: false, url: job.url };
  if (job?.phase === 'failed') return { ...base, tone: 'fail', text: job.error ?? SETUP_TEXT.loginWait, canLogin: true };
  return { ...base, tone: 'wait', text: SETUP_TEXT.loginWait, canLogin: true };
}

export function setupView(status: SetupStatus | null, flags: SetupFlags): SetupView {
  const startView = (rows: SetupRowView[], enabled: boolean): SetupView => ({
    step: 'start', title: SETUP_TEXT.title, lead: SETUP_TEXT.leadStart, rows, loginRows: [],
    primary: { label: SETUP_TEXT.run, action: 'run', enabled }, hint: null, canSkip: true,
  });
  if (status === null) return startView([], false);

  const byId = new Map(status.items.map(item => [item.id, item]));
  const rows = status.items.map(item => rowView(item, flags));
  const ai = AI_TOOLS.map(tool => byId.get(tool)).filter((item): item is SetupItem => item !== undefined);
  const installedAi = ai.filter(item => item.state === 'ok');
  const installing = status.items.some(item => item.state === 'installing');
  // ログインの行は、入っていない道具も並べる（「入れる」を出す）。契約がそちらの人が、この画面から入れられずに止まらないように。
  const loginRows = ai.map(item => loginRowView(item.id as AiTool, item));
  const installingView: SetupView = {
    step: 'installing', title: SETUP_TEXT.title, lead: SETUP_TEXT.leadInstalling, rows, loginRows: [],
    primary: { label: SETUP_TEXT.running, action: 'run', enabled: false }, hint: null, canSkip: true,
  };

  if (installing) return installingView;

  const done = AI_TOOLS.filter(tool => loggedIn(byId.get(tool)));
  if (done.length > 0) {
    const rest = installedAi.map(item => item.id as AiTool).filter(tool => !done.includes(tool));
    const lead = `${done.map(tool => SHORT_NAMES[tool]).join(' と ')} で AI に頼めます。${rest.map(tool => `${SHORT_NAMES[tool]} は後からログインできます。`).join('')}`;
    return {
      step: 'done', title: SETUP_TEXT.doneTitle, lead, rows: [], loginRows,
      primary: { label: SETUP_TEXT.finish, action: 'finish', enabled: true }, hint: null, canSkip: false,
    };
  }

  // 片方は入っているが、もう片方がまだ入っていない・古い: 押す前は「準備を始める」から（入っている方へ先にログインしてもよいが、
  // 入れる入口を隠すと、契約がもう片方の人は先へ進めない）。失敗した物は下の「片方が失敗」の場面で扱う。
  const needsInstall = ai.some(item => item.installable && (item.state === 'missing' || item.state === 'outdated'));
  // ただし、ログインが進んでいる・失敗した直後は、ログインの場面に留まる（画面を開き直した時に、進み具合や失敗の理由を隠さない）。
  const loginActive = ai.some(item => item.loginJob !== undefined && item.loginJob.phase !== 'idle');
  if (installedAi.length > 0 && needsInstall && !flags.started && !loginActive) return startView(rows, true);

  if (installedAi.length > 0) {
    // 片方が入らなかった: 失敗した行の「やり直す」を見せてから、押してもらって先へ進む。
    if (ai.some(item => item.state === 'failed') && !flags.wantsLogin) {
      return {
        step: 'installing', title: SETUP_TEXT.title, lead: SETUP_TEXT.leadPartial, rows, loginRows: [],
        primary: { label: SETUP_TEXT.next, action: 'next', enabled: true }, hint: null, canSkip: true,
      };
    }
    return {
      step: 'login', title: SETUP_TEXT.loginTitle, lead: SETUP_TEXT.leadLogin, rows: [], loginRows,
      primary: { label: SETUP_TEXT.finish, action: 'finish', enabled: false }, hint: SETUP_TEXT.hintLogin, canSkip: true,
    };
  }

  // AI の道具が 1 つも入っていない。
  if (!flags.started) return startView(rows, true);
  // 押した後: 失敗した物があれば最初の場面に戻してやり直せるようにする。無ければ、導入中に変わるまで「準備しています…」で待つ
  // （押した直後の 1 回の読み直しまでに「準備を始める」が押せる状態へ戻ると、2 回押されてしまう）。
  if (ai.some(item => item.state === 'failed')) return startView(rows, true);
  return installingView;
}

/** 「編集を始める」の後に AI タブが選ぶ道具。ログインできた方。複数なら今の選択（今の選択が使えなければ claude、それも無ければ並びの先頭）。 */
export function preferredTool(status: SetupStatus, current: AiTool | null): AiTool | null {
  const done = AI_TOOLS.filter(tool => loggedIn(status.items.find(item => item.id === tool)));
  if (done.length === 0) return null;
  if (done.length === 1) return done[0]!;
  if (current !== null && done.includes(current)) return current;
  return done.includes('claude') ? 'claude' : done[0]!;
}
