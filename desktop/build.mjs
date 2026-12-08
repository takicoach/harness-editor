import {cp, mkdir, readFile, writeFile, chmod, mkdtemp, symlink, readdir, readlink, realpath} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join, relative, isAbsolute, resolve} from 'node:path';
import {packager} from '@electron/packager';
import {Resvg} from '../node_modules/@resvg/resvg-js/index.js';
import {buildCutoutTool, foreignPlatformPath, stageEditorSources, stageTranscriptionScript} from './runtime-support.mjs';
const repo = fileURLToPath(new URL('..',import.meta.url));
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('初版はApple Silicon Macでビルドしてください');
// 組み立て先の OS・CPU。アプリへ写す時に、これに合わない部品（他 OS 用の端末部品など）を外す。
const target={platform:'darwin',arch:'arm64'};
const appVersion = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')).version;
const out = join(repo,'dist','desktop');await mkdir(out,{recursive:true});
const stage = await mkdtemp(join(out,'build-'));
const cache = join(out,'downloads');await mkdir(cache,{recursive:true});
function run(bin,args,cwd=repo,env=process.env) {
  const result=spawnSync(bin,args,{cwd,env,stdio:'inherit'});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error(`${bin} exited ${result.status}`);
}
async function download(url,file,sha) {
  if(existsSync(file)&&createHash('sha256').update(await readFile(file)).digest('hex')===sha)return;
  console.log(`Download ${url}`);
  const response=await fetch(url);if(!response.ok)throw new Error(`${url}: ${response.status}`);
  const data=Buffer.from(await response.arrayBuffer());
  if(createHash('sha256').update(data).digest('hex')!==sha)throw new Error(`Checksum mismatch: ${url}`);
  await writeFile(file,data);
}
const nodeVersion='22.23.2';
const nodeArchive=join(cache,`node-v${nodeVersion}-darwin-arm64.tar.gz`);
await download(`https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-darwin-arm64.tar.gz`,nodeArchive,'61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6');
run('/usr/bin/tar',['-xzf',nodeArchive,'-C',stage]);
const nodeRoot=join(stage,`node-v${nodeVersion}-darwin-arm64`), node=join(nodeRoot,'bin','node');
const runtime=join(stage,'runtime');
await stageEditorSources(repo, runtime);
await stageTranscriptionScript(repo, runtime);
await mkdir(join(runtime,'desktop'),{recursive:true});
for(const file of ['server-prebuilt.mjs','prebuild.mjs','prebuild-optional-ui.mjs','paid-plugin-probes.mjs']) await cp(join(repo,'desktop',file),join(runtime,'desktop',file));
await cp(join(repo,'desktop/runtime/package.json'),join(runtime,'package.json'));
await cp(join(repo,'desktop/runtime/package-lock.json'),join(runtime,'package-lock.json'));
const buildEnv={...process.env,PATH:`${join(nodeRoot,'bin')}:${process.env.PATH}`};
run(node,[join(nodeRoot,'lib/node_modules/npm/bin/npm-cli.js'),'ci','--omit=dev','--no-audit','--no-fund'],runtime,buildEnv);
// 事前ビルド（Vite の開発サーバーと tsx を起動時に使わない）。runtime の写しと、その node_modules の esbuild で束ねる。
run(node,[join(runtime,'desktop','prebuild.mjs'),'--root',runtime,'--out',join(runtime,'prebuilt')],runtime,buildEnv);
for(const file of ['prebuilt/server/server.mjs','prebuilt/server/paid-plugin-core.mjs','prebuilt/server/frame-runtime.mjs','prebuilt/ui/src/app/main.js','prebuilt/ui/src/preview/native/renderPage.js'])
 if(!existsSync(join(runtime,file)))throw new Error(`事前ビルドの出力がありません: ${file}`);
await mkdir(join(runtime,'tools'),{recursive:true});
await cp(join(nodeRoot,'lib/node_modules/npm'),join(runtime,'lib/node_modules/npm'),{recursive:true});
await symlink('../lib/node_modules/npm/bin/npm-cli.js',join(runtime,'tools/npm'));
await symlink('../lib/node_modules/npm/bin/npx-cli.js',join(runtime,'tools/npx'));
await cp(node,join(runtime,'tools/node'));await cp(join(nodeRoot,'LICENSE'),join(runtime,'tools/NODE-LICENSE'));
const media=join(out,'media');
for(const name of ['ffmpeg','ffprobe']){
 const binary=join(media,'installed','bin',name);
 if(!existsSync(binary))throw new Error('先に node desktop/build-media.mjs を実行してください');
 await cp(binary,join(runtime,'tools',name));await chmod(join(runtime,'tools',name),0o755);
 run(join(runtime,'tools',name),['-version']);
}
await cp(join(media,'sources'),join(runtime,'tools/media-sources'),{recursive:true});
// サムネの人物の切り抜き（計画 2）。arm64＋x86_64 の 1 本を ffmpeg と同じく runtime/tools に置く（下の codesign --deep の封に入る）。
await buildCutoutTool(repo,join(runtime,'tools','harness-cutout'));
const chromeManifest=JSON.parse(await readFile(join(repo,'src/server/native-chromium-sha-verified.json'),'utf8'));
const chrome=chromeManifest.artifacts.find(item=>item.platform==='mac-arm64');
const chromeZip=join(cache,`${chrome.version}-${chrome.file}`);
await download(chrome.source,chromeZip,chrome.sha256);
const chromeDir=join(runtime,'tools','chrome-for-testing',chrome.version);await mkdir(chromeDir,{recursive:true});
run('/usr/bin/ditto',['-x','-k',chromeZip,chromeDir]);
const appDir=join(stage,'app');await mkdir(appDir,{recursive:true});
await writeFile(join(appDir,'package.json'),JSON.stringify({name:'harness-editor-desktop',productName:'Harness Editor',version:appVersion,private:true,main:'main.cjs'}));
for(const file of ['main.cjs','policy.cjs','preload.cjs','secrets.cjs','editor-menu.cjs','paid-plugin-keys.cjs','paid-plugin-runtime.mjs','paid-plugin-main.mjs','paid-plugin-startup.mjs'])await cp(join(repo,'desktop',file),join(appDir,file));
await writeFile(join(appDir,'paid-plugin-build.json'),JSON.stringify({id:randomUUID()}));
await cp(join(repo,'desktop/THIRD-PARTY.md'),join(runtime,'THIRD-PARTY.md'));
const iconset=join(stage,'Harness.iconset');await mkdir(iconset);
const svg=await readFile(join(repo,'public/favicon.svg'),'utf8');
for(const size of [16,32,128,256,512])for(const scale of [1,2]){
 await writeFile(join(iconset,`icon_${size}x${size}${scale===2?'@2x':''}.png`),new Resvg(svg,{fitTo:{mode:'width',value:size*scale}}).render().asPng());
}
const icon=join(stage,'Harness.icns');run('/usr/bin/iconutil',['-c','icns','-o',icon,iconset]);
const apps=await packager({icon,dir:appDir,out:stage,name:'Harness Editor',appBundleId:'jp.takicoach.harness-editor',appVersion,extendInfo:{NSMicrophoneUsageDescription:'声で編集の指示を入力するためにマイクを使います。録音はこの Mac の中だけで文字にします。'},platform:target.platform,arch:target.arch,electronVersion:'44.4.3',asar:false,prune:false,overwrite:false});
const appPath=join(apps[0],'Harness Editor.app');
// packager's extraResource copy rewrites relative links to absolute staging paths.
// Preserve relative links for Chrome frameworks, npm and command-line shims.
await cp(runtime,join(appPath,'Contents/Resources/runtime'),{recursive:true,verbatimSymlinks:true,filter:source=>!foreignPlatformPath(relative(runtime,source),target)});
const targetPty=join(appPath,'Contents/Resources/runtime',`node_modules/node-pty/prebuilds/${target.platform}-${target.arch}/pty.node`);
if(!existsSync(targetPty))throw new Error(`端末部品がアプリに入っていません: ${targetPty}`);
async function auditLinks(directory){
 for(const entry of await readdir(directory,{withFileTypes:true})){
  const file=join(directory,entry.name);
  if(entry.isSymbolicLink()){
   const target=await readlink(file),resolved=await realpath(file);
   if(isAbsolute(target)||!resolved.startsWith(resolve(appPath)+'/'))throw new Error(`Non-portable link: ${file} -> ${target}`);
  }else if(entry.isDirectory())await auditLinks(file);
 }
}
await auditLinks(appPath);
// Internal test build only. Distribution signing/notarization is a separate release step.
run('/usr/bin/codesign',['--force','--deep','--sign','-',appPath]);
run('/usr/bin/codesign',['--verify','--deep','--strict',appPath]);
const zip=join(out,`Harness-Editor-${appVersion}-mac-arm64-preview.zip`);
run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',appPath,zip]);
const result={appPath,zip,appVersion,nodeVersion,electronVersion:'44.4.3',architecture:'arm64',distribution:'preview-ad-hoc-signed',builtAt:new Date().toISOString()};
await writeFile(join(out,'latest.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
