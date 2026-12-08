// 配布版のサーバーの入口（Vite と tsx を使わない）。desktop/server.mjs と同じ環境変数・IPC で動く。
// 束ねたサーバー（prebuilt/server/server.mjs）の Vite プラグイン smeAi・smeServer を、素の node:http に載せる。
// 画面は prebuilt/ui の束を配る。/src/**/*.ts(x) の URL は同じ相対パスの .js に当てる（HTML と import map は書き換えない）。
// 有料パックを重ねた起動（HARNESS_PREBUILD_AT_LAUNCH=1）は、重ねた runtime からキャッシュへ束ね直してから使う。
import {createServer} from 'node:http';
import {createServer as createSocketServer} from 'node:net';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {mkdir, symlink} from 'node:fs/promises';
import {extname, join, normalize, relative, sep} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = process.cwd();
const cache = process.env.HARNESS_DESKTOP_CACHE;
if (!cache || !process.env.HARNESS_PROJECT_ROOT) throw new Error('Desktop directories are required');
await mkdir(cache, {recursive: true});
if (process.env.HARNESS_DESKTOP_MANAGES_PROJECT_ROOT !== '1') await mkdir(process.env.HARNESS_PROJECT_ROOT, {recursive:true});
process.env.NODE_ENV ??= 'production';
const posix = path => path.split(sep).join('/');

// 束の中の import.meta.url は「runtime の中の元のファイル」を指す（prebuild.mjs の sourceLocationPlugin）。
globalThis.__harnessRuntimeRoot = root;
globalThis.__harnessSourceFile = rel => join(root, rel);
globalThis.__harnessSourceDir = rel => join(root, rel, '..');
globalThis.__harnessSourceUrl = rel => pathToFileURL(join(root, rel)).href;

async function prebuiltDirectory() {
  if (process.env.HARNESS_PREBUILD_AT_LAUNCH !== '1') return join(root, 'prebuilt');
  // キャッシュの束からも runtime の node_modules を引けるようにする（Windows は管理者権限の要らない junction）。
  const modules = join(cache, 'node_modules');
  if (!existsSync(modules)) await symlink(join(root, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  const {prebuild} = await import('./prebuild.mjs');
  const out = join(cache, 'prebuilt');
  const {ms} = await prebuild({root, out});
  console.log(`[desktop] 追加したパックを含めて束ね直しました（${ms} ms）`);
  return out;
}
const prebuilt = await prebuiltDirectory();
const ui = join(prebuilt, 'ui'), publicDir = join(root, 'public');
const app = await import(pathToFileURL(join(prebuilt, 'server', 'server.mjs')).href);

const port = Number(process.env.HARNESS_DESKTOP_PORT || 0) || await new Promise((accept, reject) => {
  const probe = createSocketServer(); probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(error => error ? reject(error) : accept(port)); });
});

const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8'};
// /src の下で、束ねずにそのまま配ってよい物（fonts.css などの HTML が直接読む物）。コードは束の .js だけを配る。
const rawSource = new Set(['.css', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.woff', '.woff2', '.ttf', '.otf']);
// Vite の開発サーバーと同じ守り: Host が手元以外の要求は配らない（DNS リバインディング）。/api は各ルーターが自前で確かめる。
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const localOrigin = /^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

function fileIn(base, path) {
  const file = normalize(join(base, path));
  if (file !== base && !file.startsWith(base + sep)) return undefined;
  try { return statSync(file).isFile() ? file : undefined; } catch { return undefined; }
}

/** URL のパスから配るファイルを決める（無ければ undefined）。 */
function staticFile(pathname) {
  if (pathname === '/' || pathname === '/index.html') return join(root, 'index.html');
  if (pathname === '/native-render.html') return join(root, 'native-render.html');
  if (pathname.startsWith('/src/')) {
    if (/\.(tsx?|jsx?|mjs)$/.test(pathname)) return fileIn(ui, pathname.replace(/\.(tsx?|jsx?|mjs)$/, '.js'));
    return rawSource.has(extname(pathname).toLowerCase()) ? fileIn(root, pathname) : undefined;
  }
  if (pathname.startsWith('/chunks/') || pathname.startsWith('/assets/')) return fileIn(ui, pathname);
  return fileIn(publicDir, pathname);
}

function serveStatic(req, res) {
  if (!localHost.test(req.headers.host ?? '')) {
    res.writeHead(403, {'content-type': 'text/plain; charset=utf-8'});
    res.end('Blocked request. This host is not allowed.');
    return;
  }
  if (req.headers.origin && localOrigin.test(req.headers.origin)) { res.setHeader('access-control-allow-origin', req.headers.origin); res.setHeader('vary', 'Origin'); }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname); } catch { pathname = undefined; }
  const method = req.method ?? 'GET';
  let file = pathname && !pathname.includes('\0') && (method === 'GET' || method === 'HEAD') ? staticFile(pathname) : undefined;
  // 画面の道（/?project=… 以外の深い道）を開き直した時は Vite と同じく index.html を返す。
  if (!file && method === 'GET' && (req.headers.accept ?? '').includes('text/html')) file = join(root, 'index.html');
  if (!file) { res.writeHead(404, {'content-type': 'text/plain; charset=utf-8'}); res.end('Not Found'); return; }
  const size = statSync(file).size;
  const ext = pathname?.startsWith('/src/') && /\.(tsx?|jsx?|mjs)$/.test(pathname) ? '.js' : extname(file).toLowerCase();
  const hashed = pathname?.startsWith('/chunks/') || pathname?.startsWith('/assets/');
  res.writeHead(200, {'content-type': types[ext] ?? 'application/octet-stream', 'content-length': size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache'});
  if (method === 'HEAD') { res.end(); return; }
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const httpServer = createServer();
const middlewares = [];
const server = {httpServer, middlewares: {use: handler => middlewares.push(handler)}, config: {server: {port}}};
// Vite と同じ順: 設定の plugins の順（smeAi を smeServer より前）に configureServer を呼び、listen より前に登録する。
const plugins = [app.smeAi(), app.smeServer()];
for (const plugin of plugins) await plugin.configureServer?.(server);
httpServer.on('request', (req, res) => {
  let index = 0;
  const next = error => {
    if (error) {
      console.error('[desktop] 要求の処理に失敗しました:', error);
      if (!res.headersSent) { res.writeHead(500, {'content-type': 'text/plain; charset=utf-8'}); res.end('Internal Server Error'); }
      else if (!res.writableEnded) res.end();
      return;
    }
    const handler = middlewares[index++];
    if (!handler) { serveStatic(req, res); return; }
    try {
      const value = handler(req, res, next);
      if (value && typeof value.catch === 'function') value.catch(next);
    } catch (thrown) { next(thrown); }
  };
  next();
});

let closing = false;
async function close() {
  if (closing) return; closing = true;
  const deadline = setTimeout(() => process.exit(1), 5000); deadline.unref();
  // Vite の server.close() と同じく、プラグインの closeBundle（書き出しの停止）と HTTP の終了を並べて待つ。
  await Promise.allSettled([
    ...plugins.map(plugin => plugin.closeBundle?.()),
    new Promise(done => { httpServer.close(() => done()); httpServer.closeAllConnections?.(); }),
  ]);
  process.exit(0);
}
process.on('message', message => {
  if (message === 'shutdown') void close();
  if (message?.type === 'media-roots' && typeof message.paths === 'string') {
    process.env.HARNESS_DESKTOP_MEDIA_ROOTS = message.paths;
    if (message.id) process.send?.({type:'media-roots-applied', id:message.id});
  }
});
process.on('disconnect', () => void close());
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());

await new Promise((accept, reject) => { httpServer.once('error', reject); httpServer.listen(port, '127.0.0.1', () => { httpServer.off('error', reject); accept(); }); });
const address = httpServer.address();
if (!address || typeof address === 'string') throw new Error('No local server address');
const probes = process.env.HARNESS_PAID_PLUGIN_PROBE === '1' ? new Promise(done => {
  const receive = message => {
    if (message?.type !== 'paid-plugin-probe') return;
    process.off('message', receive);
    done(message.probes);
  };
  process.on('message', receive);
}) : null;
process.send?.({type: 'ready', origin: `http://127.0.0.1:${address.port}`});
if (probes) {
  try {
    const {probePaidPluginParts} = await import('./paid-plugin-probes.mjs');
    // 確かめる部品も、束の中の同じ実体（任意部品の登録）から読む。無い物だけ従来どおりファイルから読む。
    const load = file => globalThis.__harnessServerParts?.[posix(relative(root, file))]?.() ?? app.importServerModule(file);
    await probePaidPluginParts(root, await probes, load, {frameRuntime: join(prebuilt, 'server', 'frame-runtime.mjs')});
    process.send?.({type: 'paid-plugin-parts-ready'});
  } catch (error) {
    console.error('追加したパックを読み込めません:', error);
    process.send?.({type: 'paid-plugin-parts-failed'});
    await close();
  }
}
