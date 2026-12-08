import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export async function readPrebuiltParts(repo) {
  const out = await mkdtemp(join(tmpdir(), 'harness-prebuilt-parts-'));
  try {
    await symlink(join(repo, 'node_modules'), join(out, 'node_modules'), 'dir');
    const built = spawnSync(process.execPath, [join(repo, 'desktop/prebuild.mjs'), '--root', repo, '--out', join(out, 'prebuilt')], {encoding: 'utf8'});
    assert.equal(built.status, 0, built.stderr);
    const script = `
      import {join} from 'node:path'; import {pathToFileURL} from 'node:url';
      const root = ${JSON.stringify(repo)};
      globalThis.__harnessRuntimeRoot = root;
      globalThis.__harnessSourceFile = rel => join(root, rel);
      globalThis.__harnessSourceDir = rel => join(root, rel, '..');
      globalThis.__harnessSourceUrl = rel => pathToFileURL(join(root, rel)).href;
      const app = await import(${JSON.stringify(join(out, 'prebuilt/server/server.mjs'))});
      const parts = globalThis.__harnessServerParts;
      const viaRegistry = await parts['src/server/sequence/components.ts']();
      const viaLoader = await app.importServerModule(join(root, 'src/server/sequence/components.ts'));
      const startupUnregistered = [...(globalThis.__harnessUnregisteredParts ?? [])];
      let unregistered;
      try { await app.importServerModule(join(root, 'src/server/notRegisteredPart.ts')); } catch (error) { unregistered = error.message; }
      console.log(JSON.stringify({keys: Object.keys(parts), same: viaRegistry === viaLoader, compile: typeof viaLoader.compileSequenceComponent,
        startupUnregistered, unregistered}));
      process.exit(0);`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: repo, encoding: 'utf8', env: {...process.env, HARNESS_AI_AUTO_UPDATE: '0', NODE_OPTIONS: ''}});
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout.trim().split('\n').at(-1));
  } finally {
    await rm(out, {recursive: true, force: true});
  }
}
