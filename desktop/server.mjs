import {createServer} from 'vite';
import {createServer as createSocketServer} from 'node:net';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
const root = process.cwd();
const cache = process.env.HARNESS_DESKTOP_CACHE;
if (!cache || !process.env.HARNESS_PROJECT_ROOT) throw new Error('Desktop directories are required');
await mkdir(cache, {recursive:true});
if (process.env.HARNESS_DESKTOP_MANAGES_PROJECT_ROOT !== '1') await mkdir(process.env.HARNESS_PROJECT_ROOT, {recursive:true});
const port=Number(process.env.HARNESS_DESKTOP_PORT||0)||await new Promise((accept,reject)=>{
  const probe=createSocketServer();probe.once('error',reject);
  probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(error=>error?reject(error):accept(port));});
});
// configLoader は 'native'（このプロセスは --import tsx で起動しているので vite.config.ts を素の Node で読める）。
// 'runner' は設定を読み終えた直後に Vite が module runner を閉じるため、設定経由で読み込まれた
// src/server/*.ts の後からの動的 import（ptySession.ts の node-pty、captureDriver.ts の playwright-core）が
// 「Vite module runner has been closed.」で失敗する（2026-09-21・server.test.mjs が回帰検査）。
// 'bundle' は vite.config.ts の隣に一時ファイルを書くのでアプリ同梱物の中では避ける。
// 画面は本番ビルドで配る: React の本番版になり、StrictMode の二重描画と開発用の検査が消える（開発ビルドのままだと操作→描画が
// 約 1.5 倍遅い。2026-10-20 の計測で Delete 162→107 ms・元に戻す 153→89 ms）。依存の事前バンドルでの React の選択は
// mode ではなく NODE_ENV で決まるので、両方を production にそろえる（開発者が NODE_ENV を明示していればそれを尊重）。
process.env.NODE_ENV ??= 'production';
const server = await createServer({
  root, configFile:join(root,'vite.config.ts'), configLoader:'native', cacheDir:cache, mode:process.env.NODE_ENV,
  server:{host:'127.0.0.1',port,strictPort:true,open:false,hmr:false,watch:null},
});
let closing = false;
async function close() {
  if (closing) return; closing = true;
  const deadline = setTimeout(()=>process.exit(1),5000); deadline.unref();
  await server.close(); process.exit(0);
}
process.on('message', message => {
  if (message === 'shutdown') void close();
  if (message?.type === 'media-roots' && typeof message.paths === 'string') {
    process.env.HARNESS_DESKTOP_MEDIA_ROOTS = message.paths;
    if (message.id) process.send?.({type:'media-roots-applied', id:message.id});
  }
});
process.on('disconnect',()=>void close());
process.on('SIGTERM',()=>void close());
process.on('SIGINT',()=>void close());
await server.listen();
const address = server.httpServer.address();
if (!address || typeof address === 'string') throw new Error('No local server address');
const probes = process.env.HARNESS_PAID_PLUGIN_PROBE === '1' ? new Promise(done => {
  const receive = message => {
    if (message?.type !== 'paid-plugin-probe') return;
    process.off('message', receive);
    done(message.probes);
  };
  process.on('message', receive);
}) : null;
process.send?.({type:'ready',origin:`http://127.0.0.1:${address.port}`});
if (probes) {
  try {
    const {probePaidPluginParts} = await import('./paid-plugin-probes.mjs');
    await probePaidPluginParts(root, await probes);
    process.send?.({type:'paid-plugin-parts-ready'});
  } catch (error) {
    console.error('追加したパックを読み込めません:', error);
    process.send?.({type:'paid-plugin-parts-failed'});
    await close();
  }
}
