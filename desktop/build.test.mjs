import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

test('the desktop build includes every sibling module required by main.cjs', () => {
  const main = readFileSync(new URL('./main.cjs', import.meta.url), 'utf8');
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  const stagingList = build.match(/for\s*\(const file of \[([^\]]+)\]\)\s*await cp\(join\(repo,'desktop',file\),join\(appDir,file\)\)/);
  assert.ok(stagingList, 'desktop application staging list');
  const staged = new Set([...stagingList[1].matchAll(/['"]([^'"]+)['"]/g)].map(([, file]) => file));
  const generated = [...build.matchAll(/\bwriteFile\(join\(appDir,'([^']+)'\)/g)].map(([, file]) => file);
  for (const file of generated) staged.add(file);
  const required = [...main.matchAll(/\b(?:require|import)\s*\(\s*['"]\.\/([^/'"]+)['"]\s*\)/g)].map(([, file]) => file);
  assert.ok(required.length > 0, 'main.cjs has sibling dependencies');
  assert.deepEqual([...new Set(required)].filter(file => !staged.has(file)), []);
});

test('the prebuilt server and every sibling module it imports ship in the trusted bundled runtime', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  const {dependencies} = JSON.parse(readFileSync(new URL('./runtime/package.json', import.meta.url), 'utf8'));
  const list = build.match(/for\(const file of \[([^\]]+)\]\) await cp\(join\(repo,'desktop',file\),join\(runtime,'desktop',file\)\)/);
  assert.ok(list, 'runtime staging list');
  const staged = new Set([...list[1].matchAll(/['"]([^'"]+)['"]/g)].map(([, file]) => file));
  assert.ok(staged.has('server-prebuilt.mjs'));
  const pending = ['server-prebuilt.mjs'], seen = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(staged.has(file), `${file} must be staged into runtime/desktop`);
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    for (const [, sibling] of text.matchAll(/(?:from\s+|import\s*\(\s*)['"]\.\/([^/'"]+\.mjs)['"]/g)) pending.push(sibling);
  }
  assert.ok(seen.has('paid-plugin-probes.mjs') && seen.has('prebuild.mjs') && seen.has('prebuild-optional-ui.mjs'));
  // The bundle is built with the runtime's own esbuild and TypeScript; tsx stays for the forked .ts helpers.
  for (const name of ['tsx', 'zod', 'esbuild', 'typescript']) assert.ok(dependencies[name], name);
  assert.match(build, /prebuild\.mjs'\),'--root',runtime,'--out',join\(runtime,'prebuilt'\)/);
});

test('the app copy of the runtime leaves out other platforms\' parts and checks the target terminal part is there', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.match(build, /cp\(runtime,join\(appPath,'Contents\/Resources\/runtime'\),\{[^}]*filter:[^}]*foreignPlatformPath\(relative\(runtime,source\),target\)/);
  assert.match(build, /node-pty\/prebuilds\/\$\{target\.platform\}-\$\{target\.arch\}\/pty\.node/);
  assert.match(build, /platform:target\.platform,arch:target\.arch/);
});

test('the editor license and third-party notices are copied into the app runtime', () => {
  // コピーの一覧は runtime-support.mjs の stageEditorSources に移った。build.mjs はそれを呼ぶ。
  assert.match(readFileSync(new URL('./build.mjs', import.meta.url), 'utf8'), /await stageEditorSources\(repo, runtime\)/);
  const build = readFileSync(new URL('./runtime-support.mjs', import.meta.url), 'utf8');
  const list = build.match(/for ?\(const entry of \[([^\]]+)\]\) \{\s*await cp\(join\(repo,entry\),join\(runtime,entry\)/);
  assert.ok(list, 'runtime source staging list');
  const staged = new Set([...list[1].matchAll(/'([^']+)'/g)].map(([, entry]) => entry));
  for (const entry of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(staged.has(entry), entry);
});
