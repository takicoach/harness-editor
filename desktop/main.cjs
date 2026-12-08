const { runEditorMenu } = require('./editor-menu.cjs');
const {app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, shell, safeStorage} = require('electron');
const {spawn} = require('node:child_process');
const {createPublicKey, randomUUID} = require('node:crypto');
const {mkdirSync, existsSync, appendFileSync, readFileSync, renameSync, writeFileSync} = require('node:fs');
const {createServer: createSocketServer} = require('node:net');
const {basename, join, resolve} = require('node:path');
const {installNavigationGuards, validateProjectRoot, widenBackendThreadPool, childHasExited, allowMediaPermission, applyWindowTheme, applyWindowGlass, glassEnabled, windowColorOptions, themeSourceFor, glassSupported, initialWindowSize, WINDOW_MIN} = require('./policy.cjs');
const {fromEditorFrame, projectRootStatus, projectRootHistory, selectProjectRoot, validateMediaRoot, mediaRootOverlaps, resolveFolderPathIfPresent, folderRestrictionReason} = require('./policy.cjs');
const {handleSecretMessage} = require('./secrets.cjs');
const pluginKeys = require('./paid-plugin-keys.cjs');
app.setName('Harness Editor');
app.setPath('userData', process.env.HARNESS_DESKTOP_USER_DATA ? resolve(process.env.HARNESS_DESKTOP_USER_DATA) : join(app.getPath('appData'),'Harness Editor'));
let window, backend, origin, quitting = false, stopping = false;
let pluginController, renderWait, recovering = false, started = false, restartRequested = false;
const runtime = app.isPackaged ? join(process.resourcesPath,'runtime') : resolve(__dirname,'..');
const {email: feedbackEmail} = require(join(runtime,'src','shared','feedbackTarget.json'));
const node = app.isPackaged ? join(runtime,'tools','node') : process.env.HARNESS_DESKTOP_NODE;
let projectRoot;
let recentProjectRoots = [];
let unavailableMediaRoots = [];
let projectRootBusy = false, projectRootClose;
let mediaRootBusy = false;
let changeProjectRoot;
const settingsFile=join(app.getPath('userData'),'desktop-settings.json');
const applicationRoot=app.isPackaged ? resolve(process.resourcesPath,'../..') : runtime;
const log = join(app.getPath('userData'),'desktop.log');
const portFile = join(app.getPath('userData'),'server-port.json');
function savedPort() {
  if(!existsSync(portFile))return 0;
  const port=JSON.parse(readFileSync(portFile,'utf8')).port;
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('保存された接続設定が不正です');
  return port;
}
function writeLog(value) {
  // A full data volume can be the reason we're starting the bundled runtime again.
  try { appendFileSync(log, `${new Date().toISOString()} ${value}\n`); }
  catch { console.warn(value); }
}
function reportError(title,message) {
  writeLog(`${title}: ${message}`);
  if(process.env.HARNESS_DESKTOP_TEST!=='1')dialog.showErrorBox(title,message);
}
function stopBackend() {
  if (stopping) return; stopping = true;
  void pluginController?.close();
  void endBackend(backend).catch(error => writeLog(error.message)).finally(() => { quitting=true;app.quit(); });
}
function endBackend(child) {
  if (childHasExited(child) || !child.pid) return Promise.resolve();
  return new Promise((done, reject) => {
    const finish = () => { clearTimeout(kill); clearTimeout(deadline); child.off('exit', finish); done(); };
    const kill = setTimeout(() => child.kill('SIGKILL'), 6500);
    const deadline = setTimeout(() => { child.off('exit', finish); reject(new Error('編集サーバーを終了できませんでした')); }, 9000);
    child.once('exit', finish);
    if (child.connected) child.send('shutdown', error => { if (error) child.kill('SIGTERM'); });
    else child.kill('SIGTERM');
  });
}
async function waitForPort(port) {
  if (!port) return;
  for (let retry = 0; retry < 20; retry++) {
    const free = await new Promise((done, reject) => {
      const probe = createSocketServer();
      probe.once('error', error => error.code === 'EADDRINUSE' ? done(false) : reject(error));
      probe.listen(port, '127.0.0.1', () => probe.close(error => error ? reject(error) : done(true)));
    });
    if (free) return;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('編集サーバーの接続口を解放できませんでした');
}
async function undoMenu(redo) {
  if(!window)return;
  const handled=await window.webContents.executeJavaScript(`(() => {
    const target=document.activeElement || document.body;
    if(target.closest('input,textarea,select,[contenteditable=true]'))return false;
    target.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:true,shiftKey:${redo},bubbles:true,cancelable:true}));
    return true;
  })()`);
  if(!handled)window.webContents[redo?'redo':'undo']();
}
function editorMenuItem(action, label, accelerator) {
  return { label, accelerator, click: () => void runEditorMenu(window?.webContents, action).catch(error => writeLog(error.message)) };
}
function showWindow(target) {
  if (process.env.HARNESS_DESKTOP_TEST === '1') target.showInactive();
  else target.show();
}
function readDesktopSettings() {
  try {
    const settings = JSON.parse(readFileSync(settingsFile,'utf8'));
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return settings;
  } catch { /* a fresh profile and a damaged settings file both use defaults */ }
  return {};
}
/** 設定ファイルの一部だけを書き換える（保存先と窓の大きさを互いに消さない）。 */
function writeDesktopSettings(patch) {
  const pending = `${settingsFile}.tmp`;
  writeFileSync(pending,JSON.stringify({...readDesktopSettings(),...patch}),{mode:0o600});
  renameSync(pending,settingsFile);
}
function mediaRootsSetting() {
  const {mediaRoots} = readDesktopSettings();
  return Array.isArray(mediaRoots) ? mediaRoots.filter(path => typeof path === 'string') : [];
}
async function mediaRootAvailability(roots) {
  const active = [], unavailable = [];
  if (!roots.length) return {paths:'[]', unavailable};
  const locations = await Promise.all([projectRoot,app.getPath('home'),app.getPath('userData')].map(resolveFolderPathIfPresent)).catch(() => null);
  for (const path of roots) {
    const reason = !locations ? '保存先や設定フォルダーの場所を確認できないため使えません'
      : mediaRootOverlaps(path, locations[0]) ? '今の保存先と重なるため使えません'
      : folderRestrictionReason(path, locations[1], locations[2]);
    if (reason) unavailable.push({path, key:`added:${path}`, label:basename(path), reason});
    else active.push(path);
  }
  return {paths:JSON.stringify(active), unavailable};
}
async function saveMediaRoots(roots) {
  const {paths, unavailable} = await mediaRootAvailability(roots);
  const child = backend, id = randomUUID();
  if (!child?.connected) throw new Error('編集サーバーに接続できません。もう一度お試しください。');
  const previous = mediaRootsSetting();
  writeDesktopSettings({mediaRoots:roots});
  try {
    await new Promise((done, reject) => {
      const finish = error => {
        clearTimeout(deadline);
        child.off('message', receive);
        child.off('exit', exited);
        if (error) reject(error); else done();
      };
      const receive = message => { if (message?.type === 'media-roots-applied' && message.id === id) finish(); };
      const exited = () => finish(new Error('編集サーバーとの接続が切れました。'));
      const deadline = setTimeout(() => finish(new Error('場所の変更が時間内に反映されませんでした。')), 5000);
      child.on('message', receive);
      child.once('exit', exited);
      child.send({type:'media-roots', paths, id}, error => { if (error) finish(error); });
    });
    unavailableMediaRoots = unavailable;
  } catch (error) {
    writeDesktopSettings({mediaRoots:previous});
    const {paths, unavailable} = await mediaRootAvailability(previous);
    unavailableMediaRoots = unavailable;
    if (child.connected) child.send({type:'media-roots', paths}, cause => { if (cause) writeLog(cause.message); });
    throw error;
  }
}
/** 窓の下地の今の状態（テーマと背景の透過）。画面からの知らせで更新し、もう一方の切り替えの時に使う。 */
const windowLook = {theme: 'dark', glass: false};
/** 設定ファイルの値が変わった時だけ書く（テーマの知らせは画面を開くたびに来る）。 */
function rememberDesktopSetting(key, value) {
  if (process.env.HARNESS_DESKTOP_TEST === '1' || readDesktopSettings()[key] === value) return; // 試験の窓は覚えない
  try { writeDesktopSettings({[key]: value}); } catch (error) { writeLog(`窓の設定を保存できませんでした: ${error.message}`); }
}
async function openWindow(readiness, layered) {
  // F12: 既定の窓は画面の使える大きさに収める（Air 1470×956 では使える高さが約 880 で、1440×960 は縦にはみ出していた）。保存した大きさがあればそれを優先。
  const saved = readDesktopSettings();
  const size = initialWindowSize(screen.getPrimaryDisplay().workAreaSize, saved.windowSize);
  // 背景の透過（Mac だけ・既定は入）と窓の外観は前回の画面の設定から始める（画面が開いたら setWindowGlass・setWindowTheme で合わせ直す）。
  if (glassSupported(process.platform) && ['system','light','dark'].includes(saved.themeSource)) nativeTheme.themeSource = saved.themeSource;
  windowLook.glass = glassEnabled(saved.windowGlass, process.platform);
  windowLook.theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  window = new BrowserWindow({width:size.width,height:size.height,minWidth:WINDOW_MIN.width,minHeight:WINDOW_MIN.height,...windowColorOptions(windowLook.theme,windowLook.glass,process.platform),show:false,
    title:'Harness Editor',webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,
      ...(layered ? {additionalArguments:['--harness-plugin-startup']} : {})}});
  const target = window;
  // 大きさを変え終えたら覚える（全画面・最大化の大きさは覚えない）。試験の窓は覚えない。
  if (process.env.HARNESS_DESKTOP_TEST !== '1') target.on('resized',()=>{
    if(target.isDestroyed()||target.isFullScreen()||target.isMaximized())return;
    const [width,height]=target.getSize();
    try{writeDesktopSettings({windowSize:{width,height}});}catch(error){writeLog(`窓の大きさを保存できませんでした: ${error.message}`);}
  });
  installNavigationGuards(window.webContents,origin,url=>{void shell.openExternal(url);},feedbackEmail);
  window.webContents.on('will-attach-webview',event=>event.preventDefault());
  // 音声入力のマイクだけ許す。権限の照会側（setPermissionCheckHandler）は既定のまま触らない（絞ると他の機能に響く）。
  window.webContents.session.setPermissionRequestHandler((_contents,permission,callback,details)=>callback(allowMediaPermission(permission,details,origin)));
  window.webContents.on('will-prevent-unload',event=>{
    const switching = !!projectRootClose;
    if(dialog.showMessageBoxSync(window,{type:'question',buttons:['編集に戻る',switching?'保存先を変える':'終了する'],defaultId:0,cancelId:0,message:switching?'保存していない変更があります。保存先を変えますか？':'保存していない変更があります。終了しますか？'})===1)event.preventDefault();
    else {
      restartRequested = false;
      const cancel = projectRootClose;
      projectRootClose = undefined;
      cancel?.(false);
    }
  });
  window.on('close',event=>{
    if(quitting || restartRequested)return;
    const switching = !!projectRootClose;
    // Covers pending field edits and exports as well as saved document revisions.
    const prompt = switching ? {message:'プロジェクトの保存先を変えますか？'} : {message:'Harness Editorを終了しますか？'};
    const response=dialog.showMessageBoxSync(window,{type:'question',buttons:['編集に戻る',switching?'保存先を変える':'終了する'],defaultId:0,cancelId:0,...prompt,detail:'必要な編集を保存し、書き出しの完了を確認してください。'});
    if (switching && response === 1) return;
    event.preventDefault();
    if (switching) {
      const cancel = projectRootClose;
      projectRootClose = undefined;
      cancel(false);
    } else if(response===1){quitting=true;window.destroy();stopBackend();}
  });
  target.once('closed', () => {
    if (window === target) window = undefined;
    if (renderWait?.target === target) {
      renderWait = undefined;
      readiness.fail(new Error('起動中に画面が閉じました'));
    }
    if (restartRequested) { restartRequested = false; app.relaunch(); }
    const finish = projectRootClose;
    projectRootClose = undefined;
    finish?.(true);
  });
  if (layered) {
    const current = {target, origin, readiness, committed: false, shown: false};
    renderWait = current;
    target.webContents.once('render-process-gone', () => readiness.fail(new Error('起動中に画面が停止しました')));
    target.once('ready-to-show', () => { current.shown = true; if (current.committed) readiness.painted(); });
    void target.loadURL(origin).catch(readiness.fail);
    await readiness.done;
  } else {
    target.once('ready-to-show', () => showWindow(target));
    await target.loadURL(origin);
  }
}

async function paidPlugins() {
  if (!app.isPackaged || Object.keys(pluginKeys).length === 0) return null;
  const trustedKeys = new Map(Object.entries(pluginKeys).map(([id, pem]) => {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----'))
      throw new Error('プラグインの公開鍵の設定が不正です');
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('プラグインの公開鍵の種類が不正です');
    return [id, key];
  }));
  const {createPaidPluginRuntime} = await import('./paid-plugin-runtime.mjs');
  const {id: buildId} = require('./paid-plugin-build.json');
  return createPaidPluginRuntime({base: runtime, root: join(app.getPath('userData'), 'plugins'), appVersion: app.getVersion(),
    buildId, trustedKeys, log: writeLog});
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  // 画面のテーマ（設定の明るい・暗い・OS に合わせる）が決まったら、窓の下地を合わせる（F17）。
  // Mac では vibrancy の素材の明暗も画面の明暗に合わせる（nativeTheme.themeSource。OS とアプリの明暗が違っても濁らないように）。
  ipcMain.on('harness-window-theme', (event, theme, preference) => {
    if (!applyWindowTheme(event, window, theme, origin, windowLook.glass)) return;
    windowLook.theme = theme;
    if (!glassSupported(process.platform)) return;
    const source = themeSourceFor(theme, preference);
    if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
    rememberDesktopSetting('themeSource', source);
  });
  // 設定の「背景を透かす」。再起動なしで切り替え、次の起動の窓も同じ状態で作る。
  ipcMain.on('harness-window-glass', (event, glass) => {
    if (!applyWindowGlass(event, window, glass, windowLook.theme, origin, process.platform)) return;
    windowLook.glass = glass;
    rememberDesktopSetting('windowGlass', glass);
  });
  ipcMain.on('harness-editor-painted', event => {
    const current = renderWait;
    if (!current || event.sender !== current.target.webContents || event.senderFrame !== event.sender.mainFrame
      || event.senderFrame?.url !== current.origin + '/') return;
    current.committed = true;
    if (current.shown) current.readiness.painted();
  });
  app.on('second-instance',()=>{if(window && started){if(window.isMinimized())window.restore();window.show();window.focus();}});
  app.on('before-quit',event=>{if(!quitting){event.preventDefault();if(window)window.close();else stopBackend();}});
  app.on('window-all-closed',()=>{if(!recovering && !projectRootBusy)stopBackend();});
  app.whenReady().then(async()=>{
    mkdirSync(app.getPath('userData'),{recursive:true});
    const settings=readDesktopSettings();
    const explicitRoot = process.env.HARNESS_DESKTOP_PROJECT_ROOT;
    const configuredRoot = explicitRoot || settings.projectRoot;
    projectRoot=validateProjectRoot(configuredRoot || join(app.getPath('documents'),'Harness Editor','Projects'),applicationRoot);
    recentProjectRoots = projectRootHistory(projectRoot, settings.recentProjectRoots);
    // A saved shelf may be on an unmounted drive. Start the UI without creating a substitute.
    if (explicitRoot || !configuredRoot) {
      try { mkdirSync(projectRoot,{recursive:true}); }
      catch (error) { writeLog(error.message); }
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {label:'Harness Editor',submenu:[{role:'about'},{type:'separator'},{role:'quit',label:'Harness Editorを終了'}]},
      {label:'編集',submenu:[{label:'元に戻す',accelerator:'CmdOrCtrl+Z',click:()=>void undoMenu(false).catch(error=>writeLog(error.message))},{label:'やり直す',accelerator:'CmdOrCtrl+Shift+Z',click:()=>void undoMenu(true).catch(error=>writeLog(error.message))},{type:'separator'},editorMenuItem('cut','切り取り','CmdOrCtrl+X'),editorMenuItem('copy','コピー','CmdOrCtrl+C'),editorMenuItem('paste','貼り付け','CmdOrCtrl+V'),editorMenuItem('selectAll','すべてを選択','CmdOrCtrl+A')]},
      {label:'表示',submenu:[{role:'togglefullscreen'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'}]},
      {label:'保存先',submenu:[{label:'プロジェクトフォルダーを開く',click:()=>void shell.openPath(projectRoot)},{label:'保存先を変える…',click:async()=>{
        const error = await changeProjectRoot?.();
        if (error) dialog.showErrorBox('保存先を変更できませんでした', error);
      }},{label:'ログフォルダーを開く',click:()=>void shell.openPath(app.getPath('userData'))}]},
    ]));
    if (!node || !existsSync(node)) throw new Error('同梱Node.jsが見つかりません。開発時はHARNESS_DESKTOP_NODEを指定してください。');
    const {backendArgs, prepareLayeredBackendEnv, startWithPaidPlugins, waitForDesktopReady} = await import('./paid-plugin-startup.mjs');
    const plugins = await paidPlugins().catch(error => { writeLog(error.message); return null; });
    const pluginMain = plugins ? await import('./paid-plugin-main.mjs') : null;
    if (plugins) pluginController = pluginMain.createPaidPluginController({
      plugins, dialog, window: () => window, downloads: app.getPath('downloads'), log: writeLog,
      restart: () => { restartRequested = true; window.close(); },
    });
    const preferredPort = savedPort();
    let launchedPort = preferredPort, pluginBackend;
    const enablePluginRequests = child => {
      if (pluginController && child.connected && pluginBackend !== child) {
        pluginBackend = child;
        child.send({type:'paid-plugin-ready'}, error => { if (error) writeLog(error.message); });
      }
    };
    const launch = async (selectedRuntime, plan) => {
      const env={...process.env,HARNESS_PROJECT_ROOT:projectRoot,HARNESS_DESKTOP_SECRETS:'1',HARNESS_DESKTOP_CACHE:join(app.getPath('userData'),'vite-cache'),HARNESS_MANAGED_AI_DIR:join(app.getPath('userData'),'ai-tools'),SME_NO_OPEN:'1',HARNESS_DESKTOP_PORT:String(launchedPort),NODE_ENV:'production',PATH:`${join(selectedRuntime,'tools')}:${process.env.PATH||'/usr/bin:/bin'}`};
      env.HARNESS_DESKTOP_MANAGES_PROJECT_ROOT = '1';
      env.HARNESS_DESKTOP_SHELF_SWITCH = projectRootBusy ? '1' : '0';
      const media = await mediaRootAvailability(mediaRootsSetting());
      env.HARNESS_DESKTOP_MEDIA_ROOTS = media.paths;
      unavailableMediaRoots = media.unavailable;
      delete env.NODE_OPTIONS; delete env.NODE_PATH; delete env.ELECTRON_RUN_AS_NODE; delete env.HARNESS_PAID_PLUGIN_PROBE; delete env.HARNESS_PREBUILD_AT_LAUNCH;
      widenBackendThreadPool(env);
      if(app.isPackaged){env.HARNESS_APP_VERSION=app.getVersion();env.HARNESS_FFMPEG=join(selectedRuntime,'tools','ffmpeg');env.HARNESS_FFPROBE=join(selectedRuntime,'tools','ffprobe');env.HARNESS_CUTOUT=join(selectedRuntime,'tools','harness-cutout');}
      if (plan) await prepareLayeredBackendEnv(env, join(app.getPath('userData'), 'paid-vite-cache'));
      const child = spawn(node,backendArgs(selectedRuntime,{packaged:app.isPackaged}),{cwd:selectedRuntime,env,stdio:['ignore','pipe','pipe','ipc']});
      backend = child;
      const readiness = waitForDesktopReady(child, !!plan);
      const send = message => { if (child === backend && child.connected) child.send(message, error => { if (error) writeLog(error.message); }); };
      child.on('message', message => {
        const reply = handleSecretMessage(message, {safeStorage,dir:join(app.getPath('userData'),'secrets'),fs:require('node:fs')});
        if (reply) send(reply);
        if (child === pluginBackend && child === backend)
          void pluginMain.handlePaidPluginMessage(pluginController, message, send).catch(error => writeLog(error.message));
      });
      child.stdout.on('data',data=>writeLog(data.toString()));child.stderr.on('data',data=>writeLog(data.toString()));
      child.on('exit',(code,signal)=>{
        writeLog(`server exit ${code}${signal?` ${signal}`:''}`);
        if(started && child === backend && !stopping && !recovering && !quitting){
          reportError('エディターが停止しました','編集サーバーが停止しました。ログフォルダーのdesktop.logを確認してください。');quitting=true;app.quit();
        }
      });
      try {
        origin = await readiness.origin;
        launchedPort = Number(new URL(origin).port);
        if (plan) send({type:'paid-plugin-probe', probes:plan.probes});
        else enablePluginRequests(child);
        await openWindow(readiness, !!plan);
        if (childHasExited(child)) throw new Error('画面の準備中に編集サーバーが停止しました');
      } catch (error) { readiness.fail(error); throw error; }
      finally { renderWait = undefined; }
      return child;
    };
    const stop = async () => {
      recovering = true;
      try {
        if (window) window.destroy();
        await endBackend(backend);
        backend = origin = undefined;
        await waitForPort(launchedPort);
      } finally { recovering = false; }
    };
    const start = async () => {
      const child = await startWithPaidPlugins({base: runtime, plugins, launch, stop, log: writeLog, notify: () =>
        reportError('機能パックを使わずに起動しました', '追加したパックを読み込めませんでした。設定から使う版を確かめてください。')});
      if (childHasExited(child)) throw new Error('編集サーバーが停止しました');
      started = true;
      enablePluginRequests(child);
      if (window && !window.isVisible()) showWindow(window);
      try { writeFileSync(portFile,JSON.stringify({port:launchedPort})); }
      catch (error) { writeLog(`接続口を記録できませんでした: ${error.message}`); }
      writeLog(`ready ${origin}`);
    };
    changeProjectRoot = async (recentPath) => {
      if (!started || quitting || projectRootBusy || mediaRootBusy || !window) return;
      projectRootBusy = true;
      const target = window, previous = projectRoot, recent = recentProjectRoots;
      try {
        const candidate = recentPath === undefined
          ? (await dialog.showOpenDialog(target,{title:'プロジェクトの保存先を選ぶ',defaultPath:previous,properties:['openDirectory','createDirectory']})).filePaths[0]
          : recent.find(path => path === recentPath);
        if (!candidate || window !== target || quitting) return;
        await selectProjectRoot({
          candidate, current:previous, application:applicationRoot, recent, save:writeDesktopSettings,
          home:app.getPath('home'), settings:app.getPath('userData'),
          close: () => new Promise(done => {
            if (window !== target || quitting) return done(false);
            projectRootClose = done;
            target.close();
          }),
          launch: async (folder, history) => {
            started = false;
            await stop();
            projectRoot = folder;
            recentProjectRoots = history;
            await start();
          },
        });
      } catch (error) {
        if (!window || projectRoot !== previous) {
          started = false;
          try { await stop(); projectRoot = previous; recentProjectRoots = recent; await start(); }
          catch (rollback) { reportError('起動できませんでした', rollback.message); stopBackend(); }
          reportError('保存先を変更できませんでした', error.message);
        }
        return error.message;
      } finally { projectRootBusy = false; }
    };
    ipcMain.handle('harness-project-root', async event => {
      if (!fromEditorFrame(event, window, origin)) return null;
      const path = projectRoot;
      const recent = recentProjectRoots;
      return {path, recent, status:await projectRootStatus(path)};
    });
    ipcMain.handle('harness-change-project-root', (event, path) => {
      if (!fromEditorFrame(event, window, origin) || (path !== undefined && typeof path !== 'string')) return;
      return changeProjectRoot(path);
    });
    // There is no renderer-supplied path for granting access. The only source is the OS picker.
    ipcMain.handle('harness-choose-media-root', async event => {
      if (!fromEditorFrame(event, window, origin) || mediaRootBusy || projectRootBusy || !started) return;
      mediaRootBusy = true;
      const target = window;
      try {
        const choice = await dialog.showOpenDialog(target,{title:'素材の場所を足す', properties:['openDirectory']});
        if (choice.canceled || !choice.filePaths[0] || window !== target || quitting) return;
        let path;
        try { path = await validateMediaRoot(choice.filePaths[0], app.getPath('home'), projectRoot, app.getPath('userData')); }
        catch (error) {
          if (error.code === 'EACCES' || error.code === 'EPERM')
            return {error:'アクセスが許可されていません。macOS の「プライバシーとセキュリティ」でアクセスを許可してください。'};
          if (error.code === 'ENOENT') return {error:'選んだフォルダが見つかりません。'};
          throw error;
        }
        if (window !== target || quitting) return;
        const roots = mediaRootsSetting();
        if (!roots.includes(path)) await saveMediaRoots([...roots, path]);
        return {path};
      } catch (error) { return {error:error.message}; }
      finally { mediaRootBusy = false; }
    });
    ipcMain.handle('harness-unavailable-media-roots', event => {
      if (!fromEditorFrame(event, window, origin)) return [];
      return unavailableMediaRoots;
    });
    ipcMain.handle('harness-remove-media-root', async (event, key) => {
      if (!fromEditorFrame(event, window, origin) || mediaRootBusy || projectRootBusy || !started || typeof key !== 'string') return;
      mediaRootBusy = true;
      try {
        const roots = mediaRootsSetting(), next = roots.filter(path => `added:${path}` !== key);
        if (roots.length !== next.length) await saveMediaRoots(next);
      } catch (error) { return error.message; }
      finally { mediaRootBusy = false; }
    });
    await start();
  }).catch(error=>{writeLog(error.stack||String(error));reportError('起動できませんでした',error.message);stopBackend();});
}
