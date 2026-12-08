// 配布版の事前ビルド: 画面（ブラウザ）とサーバーを esbuild で束ねる。開発時（npm run dev）は使わない。
// 配布の組み立て（build.mjs）が runtime の写しで 1 回流し、有料パックを重ねた起動では重ねた runtime から毎回流し直す。
//   node desktop/prebuild.mjs --root <runtime> --out <出力> [--metafile]
// 出力: <out>/ui（/src/**/*.ts の URL に対応する .js と chunks・assets）、<out>/server（server.mjs・frame-runtime.mjs・paid-plugin-core.mjs）。
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {basename, dirname, extname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as esbuild from 'esbuild';
import {optionalUiPlugin} from './prebuild-optional-ui.mjs';

/** 画面の入口。HTML と import map が指す /src/**.ts の URL は、同じ相対パスの .js として出す。 */
export const UI_ENTRIES = [
  'src/app/main.tsx',
  'src/preview/native/renderPage.ts',
  'src/preview/runtime/react.ts',
  'src/preview/runtime/react-dom.ts',
  'src/preview/runtime/jsx-runtime.ts',
  'src/preview/runtime/jsx-dev-runtime.ts',
  'src/captureRuntime/index.ts',
  'src/capturePage/runtime/react-dom-client.ts',
];

const posix = path => path.split(sep).join('/');
const assetLoaders = Object.fromEntries(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.woff', '.woff2', '.ttf', '.mp4', '.wasm'].map(ext => [ext, 'file']));

const CSS_ORDER_PLACEHOLDER = '__HARNESS_CSS_ORDER__';
// 差し込む位置は「Vite と同じ評価の順」（入口からの静的 import の深さ優先・後順）で決める。esbuild は共有の塊へ分けると評価の順が変わるため、
// 束ねた後に順位表を埋め込み、順位のある <style> は順位の順に挿し、後読みだけの CSS（順位なし）は Vite と同じく読まれた時に末尾へ足す。
const CSS_RUNTIME = `const order=JSON.parse(${JSON.stringify(CSS_ORDER_PLACEHOLDER)});const seen=new Set();
export function injectCss(id,css){if(seen.has(id))return;seen.add(id);const style=document.createElement("style");style.setAttribute("data-harness-css",id);style.textContent=css;
const rank=order[id];if(rank!==undefined){style.setAttribute("data-harness-css-rank",String(rank));
const later=[...document.head.querySelectorAll("style[data-harness-css]")].find(item=>{const value=item.getAttribute("data-harness-css-rank");return value===null||Number(value)>rank;});
if(later){document.head.insertBefore(style,later);return;}}document.head.appendChild(style);}`;

/** metafile から、各入口の静的 import を深さ優先・後順にたどった CSS の順位表を作る（ESM の評価順）。 */
export function cssOrder(metafile, root, entries) {
  const order = {}, visited = new Set();
  let next = 0;
  const visit = key => {
    if (visited.has(key) || !metafile.inputs[key]) return;
    visited.add(key);
    for (const item of metafile.inputs[key].imports) if (item.kind === 'import-statement') visit(item.path);
    if (key.startsWith('harness-css-file:')) {
      const id = posix(relative(root, key.slice('harness-css-file:'.length)));
      if (!(id in order)) order[id] = next++;
    }
  };
  for (const entry of entries) visit(entry);
  return order;
}

/** JS から読む CSS は、Vite の開発サーバーと同じく「その部品を評価した時に <style> を足す」形にする（後読みの部品の CSS も後から入る）。 */
function cssInjectPlugin(root) {
  return {
    name: 'harness-css-inject',
    setup(build) {
      build.onResolve({filter: /^harness:css-runtime$/}, () => ({path: 'css-runtime', namespace: 'harness-css'}));
      build.onLoad({filter: /.*/, namespace: 'harness-css'}, () => ({loader: 'js', contents:
        CSS_RUNTIME}));
      build.onResolve({filter: /\.css$/}, async args => {
        if (args.pluginData?.css || args.kind !== 'import-statement') return undefined;
        const resolved = await build.resolve(args.path, {resolveDir: args.resolveDir, kind: args.kind, importer: args.importer, pluginData: {css: true}});
        if (resolved.errors.length) return {errors: resolved.errors};
        return {path: resolved.path, namespace: 'harness-css-file'};
      });
      build.onLoad({filter: /.*/, namespace: 'harness-css-file'}, async ({path}) => {
        const result = await esbuild.build({entryPoints: [path], bundle: true, write: false, minify: true, logLevel: 'silent',
          external: ['/*', 'data:*'], loader: assetLoaders, outdir: '/', absWorkingDir: root});
        const css = result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
        const id = posix(relative(root, path));
        return {loader: 'js', resolveDir: dirname(path), watchFiles: [path],
          contents: `import {injectCss} from 'harness:css-runtime';injectCss(${JSON.stringify(id)},${JSON.stringify(css)});`};
      });
    },
  };
}

/** `?url` の import（pdf.js の worker）は、ファイルを assets へ出してその URL を返す。 */
function assetUrlPlugin() {
  return {
    name: 'harness-asset-url',
    setup(build) {
      build.onResolve({filter: /\?url$/}, async args => {
        const resolved = await build.resolve(args.path.slice(0, -'?url'.length), {resolveDir: args.resolveDir, kind: args.kind, importer: args.importer});
        if (resolved.errors.length) return {errors: resolved.errors};
        return {path: resolved.path, namespace: 'harness-asset-url'};
      });
      build.onLoad({filter: /.*/, namespace: 'harness-asset-url'}, async ({path}) => ({contents: await readFile(path), loader: 'file', resolveDir: dirname(path)}));
    },
  };
}

export async function buildUi({root, out, metafile = false}) {
  const result = await esbuild.build({
    absWorkingDir: root, write: false,
    entryPoints: UI_ENTRIES.map(entry => join(root, entry)),
    outbase: root, outdir: join(out, 'ui'), entryNames: '[dir]/[name]', chunkNames: 'chunks/[name]-[hash]', assetNames: 'assets/[name]-[hash]',
    publicPath: '/', bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true,
    legalComments: 'none', logLevel: 'warning', metafile: true, jsx: 'automatic',
    alias: {'@harness/frame-runtime': join(root, 'src/captureRuntime/index.ts')},
    define: {'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true',
      'import.meta.env.MODE': '"production"', 'import.meta.env.SSR': 'false', 'import.meta.env.BASE_URL': '"/"'},
    loader: assetLoaders,
    plugins: [optionalUiPlugin(), cssInjectPlugin(root), assetUrlPlugin()],
  });
  const table = JSON.stringify(JSON.stringify(cssOrder(result.metafile, root, UI_ENTRIES)));
  let embedded = 0;
  for (const file of result.outputFiles) {
    let contents = file.contents;
    if (file.path.endsWith('.js')) {
      const text = file.text;
      if (text.includes(CSS_ORDER_PLACEHOLDER)) {
        contents = text.replace(new RegExp(`(["'\`])${CSS_ORDER_PLACEHOLDER}\\1`, 'g'), () => { embedded++; return table; });
      }
    }
    await mkdir(dirname(file.path), {recursive: true});
    await writeFile(file.path, contents);
  }
  if (embedded !== 1) throw new Error(`CSS の順位表を埋め込めません（${embedded} か所）`);
  return result;
}

const sourceFile = /\.(m?[jt]sx?|cjs)$/;
const testFile = /\.(test|spec)\.[^/]+$/;

/**
 * サーバーの任意部品（無い時は使わない部品）を束の中に登録する。ファイルの有無はこの束を作った時点の木で決まる（OSS の木には有料の部品が無いので入らない）。
 * 対象: new URL('./X.ts', import.meta.url か その値を受けた変数) で場所を示している部品、src/server/<名前>/researchSource.ts、パックの確認が読む部品。
 */
export function findServerParts(root) {
  const parts = new Set();
  const visit = dir => {
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== '__fixtures__') visit(file); continue; }
      if (!/\.tsx?$/.test(entry.name) || testFile.test(entry.name)) continue;
      const text = readFileSync(file, 'utf8');
      // 第 2 引数は import.meta.url を直接でも、それを受け取った変数（metaUrl など）でもよい。
      for (const match of text.matchAll(/new URL\(\s*(['"])(\.{1,2}\/[^'"]+\.tsx?)\1\s*,/g)) {
        const target = resolve(dirname(file), match[2]);
        if (existsSync(target) && target.startsWith(join(root, 'src') + sep)) parts.add(posix(relative(root, target)));
      }
    }
  };
  visit(join(root, 'src', 'server'));
  const server = join(root, 'src', 'server');
  for (const entry of readdirSync(server, {withFileTypes: true}))
    if (entry.isDirectory() && existsSync(join(server, entry.name, 'researchSource.ts'))) parts.add(`src/server/${entry.name}/researchSource.ts`);
  for (const file of ['src/server/sequence/components.ts', 'src/core/sequence/installedTextStylePack.ts', 'src/server/proFeatures/startup.ts'])
    if (existsSync(join(root, file))) parts.add(file);
  return [...parts].sort();
}

/**
 * 1 ファイルに束ねると import.meta.url が束の場所を指し、元のファイルの隣の .json・.tsx・.py を探す所が壊れる。
 * 各ファイルの import.meta.url を「runtime の中の元のファイル」に置き換える（src は同梱しているので、そのまま見つかる）。
 */
export function sourceLocationPlugin(root) {
  return {
    name: 'harness-source-location',
    setup(build) {
      build.onLoad({filter: sourceFile}, async ({path}) => {
        if (/[/\\]node_modules[/\\]/.test(path) || !path.startsWith(root + sep)) return undefined;
        const original = await readFile(path, 'utf8');
        if (!/\bimport\.meta\.(url|dirname|filename)\b/.test(original)) return undefined;
        const rel = JSON.stringify(posix(relative(root, path)));
        const contents = original
          .replace(/\bimport\.meta\.url\b/g, `globalThis.__harnessSourceUrl(${rel})`)
          .replace(/\bimport\.meta\.dirname\b/g, `globalThis.__harnessSourceDir(${rel})`)
          .replace(/\bimport\.meta\.filename\b/g, `globalThis.__harnessSourceFile(${rel})`);
        const ext = extname(path);
        return {contents, resolveDir: dirname(path), loader: ext === '.tsx' ? 'tsx' : ext === '.ts' ? 'ts' : ext === '.jsx' ? 'jsx' : 'js'};
      });
    },
  };
}

function serverEntryPlugin(root) {
  return {
    name: 'harness-server-entry',
    setup(build) {
      build.onResolve({filter: /^harness-entry:/}, args => ({path: args.path.slice('harness-entry:'.length), namespace: 'harness-entry'}));
      build.onLoad({filter: /.*/, namespace: 'harness-entry'}, ({path}) => {
        const spec = file => JSON.stringify('./' + file);
        if (path === 'parts') {
          // 任意部品の登録は最初に評価する（起動時に top-level await で部品を読む処理より前に置く）。
          const parts = findServerParts(root);
          return {resolveDir: root, loader: 'js', contents:
            `globalThis.__harnessServerParts = {${parts.map(file => `${JSON.stringify(file)}: () => import(${spec(file)})`).join(',\n')}};`};
        }
        if (path === 'server') return {resolveDir: root, loader: 'js', contents: [
          `import 'harness-entry:parts';`,
          `export {smeServer} from ${spec('src/server/plugin.ts')};`,
          `export {smeAi} from ${spec('src/server/aiPlugin.ts')};`,
          `export {importServerModule} from ${spec('src/server/optionalPart.ts')};`,
        ].join('\n')};
        if (path === 'paid-plugin-core') return {resolveDir: root, loader: 'js', contents: ['src/server/paidPlugin/installer.ts', 'src/server/paidPlugin/manifest.ts',
          'src/server/paidPlugin/zip.ts', 'src/shared/paidPluginProtocol.ts'].map(file => `export * from ${spec(file)};`).join('\n')};
        throw new Error(`unknown entry ${path}`);
      });
    },
  };
}

export async function buildServer({root, out, metafile = false}) {
  return esbuild.build({
    absWorkingDir: root,
    entryPoints: [{in: 'harness-entry:server', out: 'server'}, {in: join(root, 'src/captureRuntime/index.ts'), out: 'frame-runtime'},
      {in: 'harness-entry:paid-plugin-core', out: 'paid-plugin-core'}],
    outdir: join(out, 'server'), outExtension: {'.js': '.mjs'}, chunkNames: 'chunks/[name]-[hash]',
    bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node22', packages: 'external',
    legalComments: 'none', logLevel: 'warning', metafile, jsx: 'automatic',
    alias: {'@harness/frame-runtime': join(root, 'src/captureRuntime/index.ts')},
    plugins: [serverEntryPlugin(root), sourceLocationPlugin(root)],
  });
}

/** out を作り直す（途中で失敗した束を使わないよう、別名で作ってから置き換える）。 */
export async function prebuild({root, out, metafile = false}) {
  root = resolve(root); out = resolve(out);
  const staging = `${out}.building-${process.pid}`;
  await mkdir(staging, {recursive: true});
  const started = Date.now();
  const [ui, server] = await Promise.all([buildUi({root, out: staging, metafile}), buildServer({root, out: staging, metafile})]);
  if (metafile) {
    await writeFile(join(staging, 'ui-meta.json'), JSON.stringify(ui.metafile));
    await writeFile(join(staging, 'server-meta.json'), JSON.stringify(server.metafile));
  }
  await writeFile(join(staging, 'prebuilt.json'), JSON.stringify({format: 1, builtAt: new Date().toISOString(), ms: Date.now() - started}) + '\n');
  if (existsSync(out)) await rename(out, `${out}.old-${process.pid}-${Date.now()}`);
  await rename(staging, out);
  return {out, ms: Date.now() - started};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), get = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
  const root = get('--root') ?? process.cwd(), out = get('--out');
  if (!out) throw new Error('--out を指定してください');
  const result = await prebuild({root, out, metafile: args.includes('--metafile')});
  console.log(`prebuilt ${basename(result.out)} in ${result.ms} ms`);
}
