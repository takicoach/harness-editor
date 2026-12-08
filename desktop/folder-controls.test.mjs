import {test} from 'node:test';
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright-core';
import {expect} from '@playwright/test';
import {access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const executable = join(repo, 'desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');

test('Mac folder controls isolate startup, confirm switches and register only picker results', {skip:process.platform !== 'darwin', timeout:120_000}, async t => {
  try { await access(executable); }
  catch { t.skip('ローカルの Electron 実行ファイルがありません'); return; }
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'he-folder-controls-')));
  const profile = join(scratch,'profile'), startup = join(scratch,'startup'), destination = join(scratch,'destination');
  const saved = join(scratch,'2025','Harness Editor','projects');
  const other = join(scratch,'2026','Harness Editor','projects');
  const media = join(scratch,'media'), fixed = join(scratch,'fixed'), settings = join(profile,'desktop-settings.json');
  await Promise.all([profile,saved,other,destination,media,fixed].map(folder => mkdir(folder,{recursive:true})));
  const sample = join(media,'sample.mp4');
  await copyFile(join(repo,'src/server/__fixtures__/sample-project/public/main.mp4'),sample);
  await writeFile(settings, JSON.stringify({projectRoot:saved, recentProjectRoots:[saved,other]}));
  const env = {
    ...process.env, HARNESS_DESKTOP_NODE:process.execPath, HARNESS_DESKTOP_TEST:'1', HARNESS_DESKTOP_USER_DATA:profile,
    HARNESS_USER_DIR:join(scratch,'user'), HARNESS_SECRET_DIR:join(scratch,'secrets'), HARNESS_LEARNING_HOME:join(scratch,'learning'),
    SME_TUTORIAL:'0', HARNESS_AI_AUTO_UPDATE:'0',
  };
  delete env.HARNESS_PROJECT_ROOT;
  delete env.HARNESS_DESKTOP_PROJECT_ROOT;
  if (!process.env.HARNESS_FOLDER_SCREENSHOTS) env.SME_BROWSE_ROOTS = fixed;
  else delete env.SME_BROWSE_ROOTS;
  let app;
  const close = async () => {
    if (!app) return;
    const closed = app.waitForEvent('close',{timeout:10_000});
    await app.evaluate(({dialog,app}) => { dialog.showMessageBoxSync=()=>1; app.quit(); });
    await closed;
    app = undefined;
  };
  t.after(async () => { if (app) await close().catch(() => app?.close()); await rm(scratch,{recursive:true,force:true}); });
  const launch = async options => {
    app = await electron.launch({executablePath:executable, args:[join(repo,'desktop/main.cjs')], cwd:repo, env:options, timeout:45_000});
    return app.firstWindow();
  };
  let page = await launch({...env,HARNESS_DESKTOP_PROJECT_ROOT:startup});
  await page.getByText(/^保存先 \//).waitFor();
  const status = () => page.evaluate(() => window.harnessDesktop.projectRoot());
  assert.equal((await status()).path,startup);
  await access(startup);
  await page.getByText(`保存先 ${startup}`,{exact:true}).waitFor();
  const origin = new URL(page.url()).origin;
  const create = await fetch(`${origin}/api/create-project-empty?native=1&name=Sample`,{method:'POST'});
  assert.equal(create.status,200,await create.clone().text());
  const {id} = await create.json();
  const document = join(startup,id,'.harness','project.v2.json');
  const original = await readFile(document);
  const upload = await fetch(`${origin}/api/create-project?native=1&name=Uploaded&video=sample.mp4`,{
    method:'POST', body:await readFile(sample), headers:{'content-type':'application/octet-stream'},
  });
  assert.equal(upload.status,200,await upload.clone().text());
  await page.reload();
  await page.getByText('Sample',{exact:true}).waitFor();
  const capture = async name => {
    if (!process.env.HARNESS_FOLDER_SCREENSHOTS) return;
    const path = join(scratch,name);
    await page.screenshot({path});
    await copyFile(path,join(process.env.HARNESS_FOLDER_SCREENSHOTS,name));
  };
  const history = page.getByRole('combobox',{name:'最近使った保存先'});
  await expect(history.getByRole('option',{name:saved,exact:true})).toHaveText(/2025/);
  await expect(history.getByRole('option',{name:other,exact:true})).toHaveText(/2026/);
  await capture('home.png');
  if (process.env.HARNESS_FOLDER_SCREENSHOTS) {
    // The native popup is outside page.screenshot. Show the same options as a list for the evidence.
    await history.evaluate(select => select.setAttribute('size','3'));
    try { await capture('home-recent.png'); }
    finally {
      await page.getByRole('listbox',{name:'最近使った保存先'}).evaluate(select => select.removeAttribute('size'));
    }
  }
  await app.evaluate(({dialog}, selected) => {
    dialog.showOpenDialog = async (_window, options) => {
      if (!options.properties.includes('openDirectory')) throw new Error('expected folder selection');
      return {canceled:false,filePaths:[selected]};
    };
    dialog.showMessageBoxSync = (_window, options) => {
      globalThis.lastFolderPrompt = options;
      return 0;
    };
  }, destination);
  await page.evaluate(() => window.harnessDesktop.changeProjectRoot());
  assert.equal((await status()).path,startup);
  const confirmation = await app.evaluate(() => globalThis.lastFolderPrompt);
  assert.match(confirmation.detail,/書き出し/);
  assert.equal(JSON.parse(await readFile(settings,'utf8')).projectRoot,saved);
  assert.equal(await page.evaluate(() => window.harnessDesktop.changeProjectRoot('/never-approved')),undefined);
  page.on('dialog', () => {}); // Electron main answers beforeunload.
  await app.evaluate(({dialog}) => {
    dialog.showMessageBoxSync = (_window, options) => {
      globalThis.lastFolderPrompt = options;
      return options.message.includes('保存していない') ? 0 : 1;
    };
  });
  await page.evaluate(() => {
    window.testDirty = event => { event.preventDefault(); event.returnValue=''; };
    window.addEventListener('beforeunload',window.testDirty);
  });
  await page.getByRole('button',{name:'変える',exact:true}).click();
  await expect.poll(() => app.evaluate(() => globalThis.lastFolderPrompt.message)).toContain('保存していない');
  await expect(page.getByRole('button',{name:'変える',exact:true})).toBeEnabled();
  assert.equal((await status()).path,startup);
  await page.evaluate(() => window.removeEventListener('beforeunload',window.testDirty));
  await app.evaluate(({dialog}) => { dialog.showMessageBoxSync=()=>1; });
  const changed = app.waitForEvent('window');
  await page.getByRole('button',{name:'変える',exact:true}).click();
  page = await changed;
  await page.getByText(`保存先 ${destination}`,{exact:true}).waitFor();
  assert.deepEqual((await status()).recent,[startup,saved,other]);
  assert.deepEqual(await readFile(document),original);
  await expect.poll(async () => JSON.parse(await readFile(settings,'utf8')).projectRoot).toBe(destination);
  const returned = app.waitForEvent('window');
  await page.getByRole('combobox',{name:'最近使った保存先'}).selectOption(startup);
  page = await returned;
  await page.getByText(`保存先 ${startup}`,{exact:true}).waitFor();
  await app.evaluate(({dialog}, selected) => {
    dialog.showOpenDialog=async () => ({canceled:false,filePaths:[selected]});
  }, media);
  await page.getByRole('button',{name:/新しく作る/}).click();
  await page.getByText('フォルダから選ぶ',{exact:true}).click();
  await page.getByRole('button',{name:'＋ 場所を足す'}).click();
  await page.getByRole('button',{name:/sample\.mp4/}).waitFor();
  await capture('media-picker.png');
  const link = await fetch(`${origin}/api/create-project-link?${new URLSearchParams({native:'1',name:'Linked',path:sample})}`,{method:'POST'});
  assert.equal(link.status,200,await link.clone().text());
  assert.equal((await fetch(`${origin}/api/browse`, {method:'POST',body:JSON.stringify({path:saved})})).status,405);
  await page.getByRole('button',{name:'mediaを取り消す'}).click();
  await page.getByRole('button',{name:'media',exact:true}).waitFor({state:'detached'});
  assert.equal((await fetch(`${origin}/api/browse?path=${encodeURIComponent(media)}`)).status,403);
  await page.getByRole('button',{name:'＋ 場所を足す'}).click();
  await page.getByRole('button',{name:/sample\.mp4/}).waitFor();
  await close();
  page = await launch(env);
  await page.getByText(`保存先 ${startup}`,{exact:true}).waitFor();
  const listing = await (await fetch(`${new URL(page.url()).origin}/api/browse`)).json();
  assert.equal(listing.roots.at(-1).path,media);
  const overlap = join(media,'project-shelf');
  await mkdir(overlap);
  await app.evaluate(({dialog}, selected) => {
    dialog.showOpenDialog=async () => ({canceled:false,filePaths:[selected]});
    dialog.showMessageBoxSync=()=>1;
  }, overlap);
  const overlapped = app.waitForEvent('window');
  await page.getByRole('button',{name:'変える',exact:true}).click();
  page = await overlapped;
  await page.getByText(`保存先 ${overlap}`,{exact:true}).waitFor();
  await page.getByRole('button',{name:/新しく作る/}).click();
  await page.getByText('フォルダから選ぶ',{exact:true}).click();
  await page.getByText('今の保存先と重なるため使えません').waitFor();
  await expect(page.getByRole('button',{name:'media',exact:true})).toBeDisabled();
  assert.equal((await fetch(`${origin}/api/browse?path=${encodeURIComponent(media)}`)).status,403);
  await capture('media-picker-overlap.png');
  await page.getByRole('button',{name:'mediaを取り消す'}).click();
  await page.getByRole('button',{name:'media',exact:true}).waitFor({state:'detached'});
  assert.deepEqual(JSON.parse(await readFile(settings,'utf8')).mediaRoots,[]);
  await close();
});
