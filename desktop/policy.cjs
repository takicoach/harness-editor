const {dirname, isAbsolute, resolve, sep} = require('node:path');
const {opendir, realpath} = require('node:fs/promises');
exports.isEditorURL = (value, origin) => {
  try { const url = new URL(value); return url.origin === origin && url.username === '' && url.password === ''; }
  catch { return false; }
};
// マイクだけを、この編集画面からの要求に限って許す（「AIに依頼」の音声入力）。カメラ・画面共有・通知などは今までどおり断る。
exports.allowMediaPermission = (permission, details, origin) => {
  if (permission !== 'media') return false;
  if (!exports.isEditorURL(details?.requestingUrl ?? '', origin)) return false;
  const types = details?.mediaTypes ?? [];
  return types.length > 0 && types.every(type => type === 'audio');
};
exports.isExternalURL = (value, feedbackEmail = '') => {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return true;
    if (url.protocol !== 'mailto:' || !feedbackEmail || value.includes('#') || value.length > 8000
      || url.pathname !== feedbackEmail || !/^[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}$/.test(url.pathname)) return false;
    return [...url.searchParams.keys()].every(key => key === 'subject' || key === 'body')
      && url.searchParams.getAll('subject').length <= 1 && url.searchParams.getAll('body').length <= 1
      && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(url.searchParams.get('subject') ?? '');
  } catch { return false; }
};

exports.installNavigationGuards = (contents, origin, openExternal, feedbackEmail) => {
  contents.setWindowOpenHandler(({url})=>{
    if(exports.isExternalURL(url, feedbackEmail))openExternal(url);
    return {action:'deny'};
  });
  contents.on('will-navigate',(event,url)=>{
    if(exports.isEditorURL(url,origin))return;
    event.preventDefault();
    if(exports.isExternalURL(url, feedbackEmail))openExternal(url);
  });
};
exports.validateProjectRoot = (value, appRoot) => {
  if (!isAbsolute(value)) throw new Error('保存先には絶対パスを指定してください');
  const folder = resolve(value), application = resolve(appRoot);
  if (folder === application || folder.startsWith(application + sep)) throw new Error('保存先はアプリの外に指定してください');
  return folder;
};
const folderChecks = new Map();
const FOLDER_CHECK_TIMEOUT = 5000;
async function checkFolder(operation, folder, run, timeoutMs = FOLDER_CHECK_TIMEOUT) {
  const key = `${operation}:${folder}`;
  let work = folderChecks.get(key);
  if (!work) {
    work = Promise.resolve().then(run).finally(() => folderChecks.delete(key));
    folderChecks.set(key, work);
  }
  let timer;
  try {
    return await Promise.race([work, new Promise((_done, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('フォルダーが応答しません。ドライブの接続を確認するか、別のフォルダーを選んでください。'), {code:'ETIMEDOUT'})),timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}
exports.resolveFolderPath = (folder, {real = realpath, timeoutMs} = {}) =>
  checkFolder('realpath', folder, () => real(folder), timeoutMs);
exports.resolveFolderPathIfPresent = async folder => {
  try { return await exports.resolveFolderPath(folder); }
  catch (error) {
    if (['ENOENT','ENOTDIR'].includes(error.code)) return resolve(folder);
    throw error;
  }
};
exports.projectRootStatus = async (folder, {open = opendir, timeoutMs} = {}) => {
  try {
    await checkFolder('opendir', folder, async () => {
      const directory = await open(folder);
      await directory.close();
    }, timeoutMs);
    return 'available';
  } catch (error) {
    if (error.code === 'ETIMEDOUT') return 'unresponsive';
    return ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unreadable';
  }
};
exports.projectRootHistory = (current, recent) => [...new Set(
  (Array.isArray(recent) ? recent : []).filter(path => typeof path === 'string' && isAbsolute(path)),
)].filter(path => path !== current).slice(0, 5);
exports.selectProjectRoot = async ({candidate, current, application, home, settings, recent, close, launch, save, io}) => {
  const folder = exports.validateProjectRoot(candidate, application);
  const status = await exports.projectRootStatus(folder, io);
  if (status === 'missing') throw new Error('選んだ保存先が見つかりません。接続を確認するか、別のフォルダを選んでください。');
  if (status === 'unreadable') throw new Error('選んだ保存先を開けません。macOS の設定でアクセスを許可してください。');
  if (status === 'unresponsive') throw new Error('選んだ保存先が応答しません。ドライブの接続を確認するか、別のフォルダーを選んでください。');
  // リンクを経由してアプリの中を置き場にすることも防ぐ。
  const actual = await exports.resolveFolderPath(folder, io);
  exports.validateProjectRoot(actual, await exports.resolveFolderPath(application, io));
  const reason = await folderRestriction(folder, actual, home, settings);
  if (reason) throw new Error(reason);
  if (folder === current || !await close()) return;
  const recentProjectRoots = exports.projectRootHistory(folder, [current, ...recent]);
  await launch(folder, recentProjectRoots);
  save({projectRoot:folder, recentProjectRoots});
};
const containsFolder = (parent, child) => parent === child || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
exports.mediaRootOverlaps = (chosen, other) => containsFolder(chosen, other) || containsFolder(other, chosen);
exports.folderRestrictionReason = (folder, home, settings) => {
  if (home) {
    const library = resolve(home, 'Library');
    const cloudFolder = ['Mobile Documents','CloudStorage'].some(name => containsFolder(resolve(library,name), folder));
    if (exports.mediaRootOverlaps(folder, library) && !cloudFolder) {
      return 'Library のシステム用フォルダーは選べません。iCloud Drive やクラウドストレージのフォルダーは選べます。';
    }
  }
  if (settings && exports.mediaRootOverlaps(folder, settings)) return 'アプリの設定フォルダーと重なる場所は選べません。別のフォルダーを選んでください。';
  return null;
};
async function folderRestriction(input, actual, home, settings) {
  const [homePath, settingsPath] = await Promise.all([home, settings].map(path => path && exports.resolveFolderPathIfPresent(path)));
  return exports.folderRestrictionReason(input, home, settings)
    ?? exports.folderRestrictionReason(actual, homePath, settingsPath);
}
exports.validateMediaRoot = async (selection, home, project, settings) => {
  const chosen = await exports.resolveFolderPath(selection);
  const [homePath, projectPath] = await Promise.all([home,project].map(exports.resolveFolderPathIfPresent));
  if (dirname(chosen) === chosen || chosen === homePath || homePath.startsWith(chosen + sep)) {
    throw new Error('ディスク全体やホームと重なる場所は選べません。素材のフォルダーを選んでください。');
  }
  if (exports.mediaRootOverlaps(chosen, projectPath)) throw new Error('プロジェクトの保存先と重なる場所は選べません。素材のフォルダーを選んでください。');
  const reason = await folderRestriction(selection, chosen, home, settings);
  if (reason) throw new Error(reason);
  return chosen;
};
// libuv の既定 4 本は、遅い媒体（SD カード等）の読み取りがふさぐと画面のページ本体の読み込みまで止める（2026-10-04 実測: 起動が時間切れ）。
exports.widenBackendThreadPool = env => {
  const current = Number(env.UV_THREADPOOL_SIZE);
  if (!Number.isInteger(current) || current < 16) env.UV_THREADPOOL_SIZE = '16';
  return env;
};
// 子プロセスが終わったか。外から SIGKILL/SIGTERM で終わると exitCode は null のまま signalCode にだけ値が入る。
// exitCode だけで見ると終わった子を「動いている」と誤認し、既に来た exit を待ち続けて本体が終わらない（2026-10-06 実測）。
exports.childHasExited = child => !child || child.exitCode !== null || child.signalCode !== null;
// 窓の下地（F17）。描画の前や窓の端に見える色を、鋼の地（ダーク bg-0 #020202／ライト bg-0 #cbcbcb）にそろえる。
// 最初の窓の大きさ（2026-11-30 の添削 F12）。保存した大きさがあればそれを、無ければ 1440×960 を、画面の使える大きさ（メニューバーと Dock を除く）に収める。
// 最小 1000×680 は窓の最小と同じで、これより小さい画面では最小を優先する（窓の最小を下回る大きさは作れない）。
exports.WINDOW_MIN = Object.freeze({width:1000, height:680});
exports.initialWindowSize = (workArea, saved) => {
  const valid = value => Number.isFinite(value) && value > 0;
  const base = saved && valid(saved.width) && valid(saved.height) ? saved : {width:1440, height:960};
  const fit = (want, area, min) => Math.max(min, Math.min(Math.round(want), valid(area) ? Math.floor(area) : Infinity));
  return {width:fit(base.width, workArea?.width, exports.WINDOW_MIN.width), height:fit(base.height, workArea?.height, exports.WINDOW_MIN.height)};
};
exports.windowBackground = theme => theme === 'light' ? '#cbcbcb' : '#020202';
// 背景の透過（2026-12-01、.sdd/tl-contrast/DECISIONS.md の 2）。Mac だけ、窓の後ろを OS の磨りガラス（vibrancy）で見せる。
// 素材は sidebar（仕様の「Finder の左の欄と同じ磨りガラス」）。画面の外枠・段は 83% で塗るので、素材の色は後ろの 17% にしか出ない。
// under-window との実機の見比べは、撮影の許可が無く撮れていない（実機で見て差し替える時はこの 1 行）。既定は入（設定に保存が無い時）。
exports.GLASS_VIBRANCY = 'sidebar';
exports.GLASS_BACKGROUND = '#00000000';
exports.glassSupported = platform => platform === 'darwin';
exports.glassEnabled = (saved, platform) => exports.glassSupported(platform) && saved !== false;
// 窓を作る時の色の決まり。透過の入は透明の下地＋vibrancy。visualEffectState は Mac では常に渡す（後から setVibrancy で
// 入れた時も、窓が手前に無い時に素材が灰色の「非アクティブ」へ変わらないように。作る時にしか渡せない）。
exports.windowColorOptions = (theme, glass, platform) => ({
  backgroundColor: glass ? exports.GLASS_BACKGROUND : exports.windowBackground(theme),
  ...(glass ? {vibrancy: exports.GLASS_VIBRANCY} : {}),
  ...(exports.glassSupported(platform) ? {visualEffectState: 'active'} : {}),
});
// vibrancy の素材の明暗は窓の外観（nativeTheme.themeSource）に従う。アプリの明暗に合わせ、「OS に合わせる」の時だけ system。
exports.themeSourceFor = (theme, preference) => preference === 'system' ? 'system' : theme;
// 画面の知らせは、自分の窓の、編集画面の最上位の枠からだけ受ける。
const fromEditorFrame = (event, target, origin) => !!target && !target.isDestroyed?.() && event?.sender === target.webContents
  && !!event.senderFrame && event.senderFrame === event.sender.mainFrame && exports.isEditorURL(event.senderFrame.url ?? '', origin);
exports.fromEditorFrame = fromEditorFrame;
// 画面がテーマを決めたら知らせてくる（preload の setWindowTheme）。透過の入では下地は透明のまま。
exports.applyWindowTheme = (event, target, theme, origin, glass = false) => {
  if (theme !== 'light' && theme !== 'dark') return false;
  if (!fromEditorFrame(event, target, origin)) return false;
  target.setBackgroundColor(glass ? exports.GLASS_BACKGROUND : exports.windowBackground(theme));
  return true;
};
// 設定の「背景を透かす」（preload の setWindowGlass）。再起動なしで vibrancy と下地を切り替える。
exports.applyWindowGlass = (event, target, glass, theme, origin, platform) => {
  if (typeof glass !== 'boolean' || !exports.glassSupported(platform)) return false;
  if (!fromEditorFrame(event, target, origin)) return false;
  target.setVibrancy(glass ? exports.GLASS_VIBRANCY : null);
  target.setBackgroundColor(glass ? exports.GLASS_BACKGROUND : exports.windowBackground(theme));
  return true;
};
