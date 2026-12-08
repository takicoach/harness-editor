import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtemp, readdir, readFile} from 'node:fs/promises';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPrebuiltParts} from './server-prebuilt-test-support.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));

function get(origin, path, headers = {}) {
  return new Promise((accept, reject) => {
    const url = new URL(origin);
    const req = request({host: url.hostname, port: url.port, path, headers}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => accept({status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Launch the prebuilt server like the desktop app does for a layered runtime: rebuild into the cache, then serve. */
async function launch() {
  const temp = await mkdtemp(join(tmpdir(), 'harness-prebuilt-server-'));
  const child = fork(join(repo, 'desktop/server-prebuilt.mjs'), [], {cwd: repo, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {...process.env,
    HARNESS_PREBUILD_AT_LAUNCH: '1', HARNESS_DESKTOP_CACHE: join(temp, 'cache'), HARNESS_PROJECT_ROOT: join(temp, 'projects'),
    HARNESS_AI_AUTO_UPDATE: '0', HARNESS_UPDATE_FIRST_DELAY_MS: '600000', SME_NO_OPEN: '1', NODE_OPTIONS: ''}});
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  const origin = await new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ready message\n${log}`)), 60_000);
    child.on('message', message => { if (message?.type === 'ready') { clearTimeout(timer); accept(message.origin); } });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`exited ${code}\n${log}`)); });
  });
  return {child, origin, temp, log: () => log};
}

test('the prebuilt server serves the bundled UI, the API and the render page without Vite or tsx', {timeout: 120_000}, async () => {
  const {child, origin, temp, log} = await launch();
  try {
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const index = await get(origin, '/');
    assert.equal(index.status, 200); assert.match(index.body, /src\/app\/main\.tsx/);
    for (const path of ['/src/app/main.tsx', '/src/preview/native/renderPage.ts', '/src/preview/runtime/react.ts', '/src/captureRuntime/index.ts',
      '/src/capturePage/runtime/react-dom-client.ts']) {
      const script = await get(origin, path);
      assert.equal(script.status, 200, path); assert.match(script.type, /^text\/javascript/, path);
    }
    assert.equal((await get(origin, '/native-render.html')).status, 200);
    assert.match((await get(origin, '/src/styles/fonts.css')).type, /^text\/css/);
    assert.equal((await get(origin, '/favicon.svg')).status, 200);
    const projects = await get(origin, '/api/projects');
    assert.equal(projects.status, 200); assert.doesNotThrow(() => JSON.parse(projects.body));
    // Server sources and files outside the served folders are never handed out.
    assert.equal((await get(origin, '/src/server/plugin.ts')).status, 404);
    assert.equal((await get(origin, '/src/%2e%2e/package.json')).status, 404);
    assert.equal((await get(origin, '/package.json')).status, 404);
    // Same DNS rebinding guard as the Vite dev server for the static files.
    assert.equal((await get(origin, '/', {host: 'attacker.example'})).status, 403);
    const deep = await get(origin, '/some/route', {accept: 'text/html'});
    assert.equal(deep.status, 200); assert.match(deep.body, /<div id="root">/);
    // The bundle locates JSON and sibling files from the original sources: nothing still points at the bundle itself.
    const server = join(temp, 'cache', 'prebuilt', 'server');
    for (const name of [...await readdir(server), ...(await readdir(join(server, 'chunks'))).map(file => `chunks/${file}`)]) {
      if (!name.endsWith('.mjs')) continue;
      assert.doesNotMatch(await readFile(join(server, name), 'utf8'), /import\.meta\.(url|dirname|filename)/, name);
    }
    assert.match(log(), /束ね直しました/);
  } finally {
    const exited = new Promise(done => child.once('exit', done));
    child.send('shutdown');
    assert.equal(await exited, 0);
  }
});

test('the server bundle registers the optional parts of the tree it was built from and loads the same instance', {timeout: 60_000}, async () => {
  const result = await readPrebuiltParts(repo);
  assert.ok(result.keys.includes('src/server/sequence/components.ts'));
  assert.ok(result.keys.every(key => /^src\/[^.]+.*\.tsx?$/.test(key) && !/\.test\./.test(key)), result.keys.join(','));
  assert.equal(result.same, true);
  // Free edit notes must be bundled. Startup also checks every optional part
  // actually present in this edition via startupUnregistered.
  assert.ok(result.keys.includes('src/server/editNotesServerPart.ts'));
  assert.deepEqual(result.startupUnregistered, []);
  // A source part missing from the bundle is an error, never a silent TypeScript transform at runtime.
  assert.match(result.unregistered ?? '', /束に登録されていない部品/);
  assert.equal(result.compile, 'function');
});
