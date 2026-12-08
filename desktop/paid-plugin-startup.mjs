import {existsSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';

/**
 * A packaged runtime ships the prebuilt UI and server (desktop/prebuild.mjs) and starts them with plain Node.
 * Without the bundle (development: npm run desktop:dev) the backend is the Vite dev server under tsx, as before.
 */
/** 配布版（packaged）で束があれば束ねたサーバー、それ以外（開発時の作業フォルダ・束の無い版）は tsx で元のサーバー。 */
export function backendArgs(runtime, {packaged = false} = {}) {
  return packaged && existsSync(join(runtime, 'prebuilt', 'server', 'server.mjs'))
    ? [join(runtime, 'desktop', 'server-prebuilt.mjs')]
    : ['--import', 'tsx', join(runtime, 'desktop', 'server.mjs')];
}

export async function prepareLayeredBackendEnv(env, cache) {
  env.TSX_DISABLE_CACHE = '1';
  // Executable code built outside the verified runtime (Vite's cache, or the rebuilt bundle) must come from this runtime for each launch.
  await rm(cache, {recursive: true, force: true});
  env.HARNESS_DESKTOP_CACHE = cache;
  env.HARNESS_PAID_PLUGIN_PROBE = '1';
  // The packaged bundle does not contain the added parts: the prebuilt server rebuilds it from the layered runtime into the cache.
  env.HARNESS_PREBUILD_AT_LAUNCH = '1';
}

/** The two IPC signals and the renderer commit can arrive in any order. */
export function waitForDesktopReady(child, layered, timeoutMs = 90_000) {
  let acceptOrigin, rejectOrigin, acceptDone, rejectDone;
  const origin = new Promise((yes, no) => { acceptOrigin = yes; rejectOrigin = no; });
  const done = new Promise((yes, no) => { acceptDone = yes; rejectDone = no; });
  // The caller first waits for the origin, then loads the window. Either promise can fail before it is awaited.
  void origin.catch(() => {}); void done.catch(() => {});
  let url, loaded = !layered, drew = !layered, finished = false;
  const clean = () => {
    finished = true;
    clearTimeout(timer);
    child.off('message', message);
    child.off('exit', exited);
    child.off('error', fail);
  };
  const check = () => { if (!finished && url && loaded && drew) { clean(); acceptDone(); } };
  const fail = error => { if (!finished) { clean(); rejectOrigin(error); rejectDone(error); } };
  const exited = (code, signal) => fail(new Error(`編集サーバーの終了: ${code ?? signal}`));
  const message = value => {
    if (value?.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(value.origin)) {
      url = value.origin; acceptOrigin(url);
    } else if (value?.type === 'paid-plugin-parts-ready') loaded = true;
    else if (layered && value?.type === 'paid-plugin-parts-failed') fail(new Error('追加したパックを読み込めませんでした'));
    check();
  };
  const timer = setTimeout(() => fail(new Error('起動が時間内に完了しませんでした')), timeoutMs);
  child.on('message', message);
  child.once('exit', exited);
  child.once('error', fail);
  return {origin, done, fail, painted() { drew = true; check(); }};
}

/** Recovery is a single attempt with the bundled base, after the failed child is gone. */
export async function startWithPaidPlugins({base, plugins, launch, stop, notify, log = () => {}}) {
  if (!plugins) return launch(base);
  let attempted = false, failure;
  try {
    await plugins.prepareStartup?.();
    const plan = await plugins.plan();
    if (plan.stamp) {
      await plugins.begin(plan);
      attempted = true;
      const value = await launch(plan.runtime, plan);
      await plugins.healthy(plan);
      return value;
    }
  } catch (error) { failure = error; }
  if (!failure) return launch(base);
  log(failure.message);
  if (attempted) await stop();
  await plugins.recover().catch(error => log(error.message));
  plugins.takeRecoveryNotice?.(); // The fallback notice covers any startup cleanup.
  const value = await launch(base);
  await notify();
  return value;
}
