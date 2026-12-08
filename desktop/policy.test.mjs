import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {isEditorURL,isExternalURL,validateProjectRoot,widenBackendThreadPool}=createRequire(import.meta.url)('./policy.cjs');
test('navigation stays on this application server',()=>{
  const origin='http://127.0.0.1:42000';
  assert.ok(isEditorURL(`${origin}/?project=demo`,origin));
  for(const url of ['http://127.0.0.1:2109','http://localhost:42000','file:///etc/passwd','javascript:alert(1)','http://user@127.0.0.1:42000'])assert.equal(isEditorURL(url,origin),false,url);
});
test('external opening rejects local file and protocol execution',()=>{
  assert.ok(isExternalURL('https://example.com/help'));
  for(const url of ['file:///tmp/x','javascript:alert(1)','smb://host/share','invalid'])assert.equal(isExternalURL(url),false);
});
test('project files cannot be stored inside replaceable app bundle',()=>{
  assert.equal(validateProjectRoot('/Users/x/Documents/Projects','/Applications/Harness.app'),'/Users/x/Documents/Projects');
  for(const path of ['relative','/Applications/Harness.app','/Applications/Harness.app/Contents/Projects'])assert.throws(()=>validateProjectRoot(path,'/Applications/Harness.app'));
});
test('switching the project shelf changes the server root and settings without touching either project', async t => {
  const {selectProjectRoot, projectRootStatus} = createRequire(import.meta.url)('./policy.cjs');
  const base = await mkdtemp(join(tmpdir(), 'he-shelf-'));
  t.after(() => rm(base, {recursive:true, force:true}));
  const old = join(base, 'old'), next = join(base, 'new'), app = join(base, 'app');
  await mkdir(join(old, 'old-job'), {recursive:true});
  await mkdir(join(next, 'new-job'), {recursive:true});
  await mkdir(app);
  await symlink(app, join(base, 'app-link'), 'dir');
  await writeFile(join(old, 'old-job', 'cut.json'), 'old edits');
  await writeFile(join(next, 'new-job', 'cut.json'), 'new edits');
  const launches = [], writes = [];
  await assert.rejects(() => selectProjectRoot({
    candidate:join(base, 'app-link'), current:old, application:app, recent:[],
    close:async () => true, launch:async root => launches.push(root), save:value => writes.push(value),
  }), /アプリの外/);
  assert.equal(await projectRootStatus(join(base, 'missing')), 'missing');
  const deps = {
    candidate:next, current:old, application:app, recent:[old, next],
    close:async () => true, launch:async root => launches.push(root), save:value => writes.push(value),
  };
  await selectProjectRoot({...deps, close:async () => false});
  assert.deepEqual(launches, []);
  assert.deepEqual(writes, []);
  await selectProjectRoot(deps);
  assert.deepEqual(launches, [next]);
  assert.deepEqual(writes, [{projectRoot:next, recentProjectRoots:[old]}]);
  let visibleHistory;
  await selectProjectRoot({...deps, launch:async (_folder, history) => { visibleHistory = history; }});
  assert.deepEqual(visibleHistory, [old]);
  assert.deepEqual(await readdir(old, {recursive:true}), ['old-job', 'old-job/cut.json']);
  assert.deepEqual(await readdir(next, {recursive:true}), ['new-job', 'new-job/cut.json']);
  assert.equal(await readFile(join(old, 'old-job', 'cut.json'), 'utf8'), 'old edits');
  assert.equal(await readFile(join(next, 'new-job', 'cut.json'), 'utf8'), 'new edits');
});
test('the backend gets a wider file-thread pool so slow linked media cannot block page loads',()=>{
  const env={};widenBackendThreadPool(env);assert.equal(env.UV_THREADPOOL_SIZE,'16');
  const own={UV_THREADPOOL_SIZE:'64'};widenBackendThreadPool(own);assert.equal(own.UV_THREADPOOL_SIZE,'64');
  const small={UV_THREADPOOL_SIZE:'4'};widenBackendThreadPool(small);assert.equal(small.UV_THREADPOOL_SIZE,'16');
  const broken={UV_THREADPOOL_SIZE:'abc'};widenBackendThreadPool(broken);assert.equal(broken.UV_THREADPOOL_SIZE,'16');
});
test('media approval rejects broad folders and a link to the project shelf', async t => {
  const {validateMediaRoot} = createRequire(import.meta.url)('./policy.cjs');
  const base = await mkdtemp(join(tmpdir(), 'he-media-policy-'));
  t.after(() => rm(base, {recursive:true, force:true}));
  const home = join(base, 'home'), projects = join(base, 'jobs', 'projects'), media = join(base, 'media');
  const library = join(home, 'Library'), settings = join(base, 'settings', 'editor');
  await Promise.all([library, settings, projects, join(projects,'case'), media].map(folder => mkdir(folder, {recursive:true})));
  const alias = join(base, 'alias');
  await symlink(projects, alias, 'dir');
  for (const path of ['/', base, home, projects, alias, join(base,'jobs'), join(projects,'case'), library, join(base,'settings')])
    await assert.rejects(() => validateMediaRoot(path, home, projects, settings), /選べません/);
  const {realpath} = await import('node:fs/promises');
  assert.equal(await validateMediaRoot(media, home, projects), await realpath(media));
});
test('project root reads time out and a stalled choice can be replaced without closing the current project', async t => {
  const {projectRootStatus, selectProjectRoot} = createRequire(import.meta.url)('./policy.cjs');
  const base = await mkdtemp(join(tmpdir(), 'he-slow-shelf-'));
  t.after(() => rm(base, {recursive:true, force:true}));
  const stalled = join(base,'stalled'), ready = join(base,'ready');
  await mkdir(ready);
  let resolveOpen, closedHandle = false;
  const opening = new Promise(done => {resolveOpen = done;});
  const io = {open:() => opening, timeoutMs:12};
  const result = await Promise.race([projectRootStatus(stalled,io), new Promise(done => setTimeout(() => done('never-returned'),80))]);
  assert.equal(result, 'unresponsive');
  const launches = [], saves = [];
  const config = {candidate:stalled, current:join(base,'current'), application:join(base,'app'), recent:[],
    close:async () => true, launch:async folder => launches.push(folder), save:value => saves.push(value)};
  await mkdir(config.application);
  await assert.rejects(() => selectProjectRoot({...config, io}), /応答しません/);
  assert.deepEqual(launches, []);
  assert.deepEqual(saves, []);
  resolveOpen({close:async () => {closedHandle = true;}});
  const slowRealpath = join(base,'slow-realpath');
  let resolveRealpath;
  const realpathResult = new Promise(done => {resolveRealpath = done;});
  await assert.rejects(() => selectProjectRoot({...config,candidate:slowRealpath, io:{
    timeoutMs:12,
    open:async () => ({close:async () => {}}),
    real:() => realpathResult,
  }}), /応答しません/);
  resolveRealpath(slowRealpath);
  assert.deepEqual(launches, []);
  await selectProjectRoot({...config,candidate:ready});
  assert.equal(closedHandle,true);
  assert.deepEqual(launches,[ready]);
});

test('the project and media pickers allow cloud directories but reject private Library and settings paths', async t => {
  const {selectProjectRoot, validateMediaRoot} = createRequire(import.meta.url)('./policy.cjs');
  const base = await mkdtemp(join(tmpdir(), 'he-cloud-policy-'));
  t.after(() => rm(base, {recursive:true, force:true}));
  const home=join(base,'home'), library=join(home,'Library'), app=join(base,'app'), project=join(base,'projects');
  const google=join(library,'CloudStorage','Provider','Media'), cloud=join(library,'Mobile Documents','Provider','Video');
  const privateFolder=join(library,'Preferences'), settings=join(library,'CloudStorage','Provider','App Settings');
  await Promise.all([app,project,google,cloud,privateFolder,settings].map(folder=>mkdir(folder,{recursive:true})));
  const alias=join(cloud,'private link');
  await symlink(privateFolder,alias,'dir');
  const real = await import('node:fs/promises').then(fs => fs.realpath);
  const launches = [];
  const pick = candidate => selectProjectRoot({candidate,current:project,application:app,home,settings,recent:[],
    close:async()=>true, launch:async folder=>launches.push(folder), save:()=>{}});
  for (const folder of [google,cloud]) {
    assert.equal(await validateMediaRoot(folder,home,project,settings),await real(folder));
    await pick(folder);
  }
  for (const folder of [library,privateFolder,alias,settings]) {
    const reason = folder===settings ? /設定/ : /Library/;
    await assert.rejects(() => validateMediaRoot(folder,home,project,settings),reason);
    await assert.rejects(() => pick(folder),reason);
  }
  assert.deepEqual(launches,[google,cloud]);
});
test('a backend ended from outside by a signal counts as already exited (2026-10-06: quit waited forever)',async()=>{
  const {childHasExited}=createRequire(import.meta.url)('./policy.cjs');
  assert.equal(childHasExited(undefined),true,'no backend');
  assert.equal(childHasExited({exitCode:null,signalCode:null}),false,'still running');
  assert.equal(childHasExited({exitCode:0,signalCode:null}),true,'normal exit');
  assert.equal(childHasExited({exitCode:null,signalCode:'SIGTERM'}),true,'SIGTERM from outside');
  // 実プロセスでも、外からの SIGKILL の後は exitCode が null のまま signalCode にだけ値が入ることを確かめる。
  const {spawn}=await import('node:child_process');
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  assert.equal(childHasExited(child),false);
  const exited=new Promise(accept=>child.once('exit',accept));
  child.kill('SIGKILL');await exited;
  assert.equal(child.exitCode,null);assert.equal(child.signalCode,'SIGKILL');
  assert.equal(childHasExited(child),true);
});
test('only microphone requests from this editor page are allowed',()=>{
  const {allowMediaPermission}=createRequire(import.meta.url)('./policy.cjs');
  const origin='http://127.0.0.1:42000',page=`${origin}/?project=demo`;
  assert.equal(allowMediaPermission('media',{requestingUrl:page,mediaTypes:['audio']},origin),true);
  for(const [permission,details] of [
    ['media',{requestingUrl:page,mediaTypes:['video']}],
    ['media',{requestingUrl:page,mediaTypes:['audio','video']}],
    ['media',{requestingUrl:page,mediaTypes:[]}],
    ['media',{requestingUrl:page}],
    ['media',{requestingUrl:'http://127.0.0.1:2109/',mediaTypes:['audio']}],
    ['media',{requestingUrl:'https://example.com/',mediaTypes:['audio']}],
    ['media',undefined],
    ['notifications',{requestingUrl:page}],
    ['display-capture',{requestingUrl:page}],
  ])assert.equal(allowMediaPermission(permission,details,origin),false,JSON.stringify([permission,details]));
});

test('opens a user-chosen mail draft from either navigation event',()=>{
  const {installNavigationGuards}=createRequire(import.meta.url)('./policy.cjs');
  const opened=[], hooks={};
  installNavigationGuards({
    setWindowOpenHandler:fn=>{hooks.open=fn;},
    on:(name,fn)=>{hooks[name]=fn;},
  },'http://localhost:42000',url=>opened.push(url),'example@example.test');
  const draft='mailto:example@example.test?subject=Test&body=Draft%0ANext';
  assert.ok(isExternalURL(draft,'example@example.test'));
  assert.equal(isExternalURL('mailto:example@example.test?bcc=other@example.test'),false);
  assert.deepEqual(hooks.open({url:draft}),{action:'deny'});
  let prevented=false;
  hooks['will-navigate']({preventDefault(){prevented=true;}},draft);
  assert.ok(prevented);
  assert.deepEqual(opened,[draft,draft]);
  hooks.open({url:'javascript:alert(1)'});
  hooks['will-navigate']({preventDefault(){}},'file:///tmp/path');
  assert.deepEqual(opened,[draft,draft]);
});

test('only permits the configured feedback address and safe mail draft fields', () => {
  const email = 'example@example.test';
  const draft = `mailto:${email}`;
  assert.equal(isExternalURL(draft, ''), false);
  assert.equal(isExternalURL(draft), false);
  assert.equal(isExternalURL(draft + '?subject=Feedback&body=One%0ATwo', email), true);
  for (const url of [
    'mailto:other@example.test?body=Test',
    draft + ',other@example.test',
    draft + '?to=other@example.test',
    draft + '?cc=other@example.test',
    draft + '?CC=other@example.test',
    draft + '?bcc=other@example.test',
    draft + '?BCC=other@example.test',
    draft + '?%63c=other@example.test',
    draft + '?subject=One&subject=Two',
    draft + '?body=One&%62ody=Two',
    draft + '?subject=Test#hash',
    draft + '?subject=Test#',
    draft + '?subject=a%00b',
    draft + '?subject=a%0Ab',
    draft + '?subject=a%09b',
    draft + '?subject=a%7Fb',
    draft + '?subject=a%E2%80%A8b',
    draft + '?subject=a%E2%80%A9b',
    draft + '?body=' + 'x'.repeat(8000),
  ]) assert.equal(isExternalURL(url, email), false, url.slice(0, 120));
});

test('the window background follows the theme: steel black for dark, steel grey for light', () => {
  const {windowBackground,applyWindowTheme}=createRequire(import.meta.url)('./policy.cjs');
  assert.equal(windowBackground('dark'), '#020202');
  assert.equal(windowBackground('light'), '#cbcbcb');
  const origin = 'http://127.0.0.1:4173';
  const colors = [];
  const contents = {mainFrame: {url: origin + '/?project=a'}};
  const target = {webContents: contents, isDestroyed: () => false, setBackgroundColor: color => colors.push(color)};
  const event = {sender: contents, senderFrame: contents.mainFrame};
  assert.equal(applyWindowTheme(event, target, 'light', origin), true);
  assert.equal(applyWindowTheme(event, target, 'dark', origin), true);
  // 知らない値・別の窓・別の生まれのページ・子の枠からは変えない。
  assert.equal(applyWindowTheme(event, target, 'sepia', origin), false);
  assert.equal(applyWindowTheme({sender: {}, senderFrame: {url: origin + '/'}}, target, 'light', origin), false);
  assert.equal(applyWindowTheme({sender: contents, senderFrame: {url: origin + '/'}}, target, 'light', origin), false);
  assert.equal(applyWindowTheme({sender: {mainFrame: {url: 'https://example.test/'}}, senderFrame: null}, {...target, webContents: {mainFrame: {url: 'https://example.test/'}}}, 'light', origin), false);
  assert.equal(applyWindowTheme(event, null, 'light', origin), false);
  assert.deepEqual(colors, ['#cbcbcb', '#020202']);
});

test('the first window fits the usable screen area and prefers a saved size (2026-11-30 F12)',()=>{
  const {initialWindowSize}=createRequire(import.meta.url)('./policy.cjs');
  // Air 1470×956: 使える高さは約 880。既定の 1440×960 は縦にはみ出していた。
  assert.deepEqual(initialWindowSize({width:1470,height:880}),{width:1440,height:880});
  assert.deepEqual(initialWindowSize({width:2560,height:1415}),{width:1440,height:960});
  assert.deepEqual(initialWindowSize({width:2560,height:1415},{width:1800,height:1100}),{width:1800,height:1100});
  // 保存した大きさも画面に収める。最小 1000×680 は下回らない。
  assert.deepEqual(initialWindowSize({width:1470,height:880},{width:1800,height:1100}),{width:1470,height:880});
  assert.deepEqual(initialWindowSize({width:900,height:600}),{width:1000,height:680});
  assert.deepEqual(initialWindowSize({width:1470,height:880},{width:'x',height:null}),{width:1440,height:880});
});
