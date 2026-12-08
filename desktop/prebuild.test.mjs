import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expandOptionalImports, expandOptionalPattern} from './prebuild-optional-ui.mjs';
import {cssOrder, findServerParts} from './prebuild.mjs';

async function tree(files) {
  const root = await mkdtemp(join(tmpdir(), 'harness-prebuild-test-'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), {recursive: true});
    await writeFile(join(root, path), text);
  }
  return root;
}

test('optional imports keep the Vite answers: fixed paths, wildcards, parent folders, sorted', async () => {
  const root = await tree({'app/a.ts': '', 'app/x/settings.tsx': '', 'app/y/settings.tsx': '', 'app/img/b.png': '', 'app/img/a.png': '',
    'server/p/pack.json': '{}', 'app/img/sub/c.png': ''});
  const app = join(root, 'app');
  assert.deepEqual(expandOptionalPattern(app, './a.ts'), ['./a.ts']);
  assert.deepEqual(expandOptionalPattern(app, './missing.ts'), []);
  assert.deepEqual(expandOptionalPattern(app, './*/settings.tsx'), ['./x/settings.tsx', './y/settings.tsx']);
  assert.deepEqual(expandOptionalPattern(app, './img/*.png'), ['./img/a.png', './img/b.png']);
  assert.deepEqual(expandOptionalPattern(app, '../server/*/pack.json'), ['../server/p/pack.json']);
  assert.throws(() => expandOptionalPattern(app, 'img/*.png'), /相対パス/);
  assert.throws(() => expandOptionalPattern(app, './img/{a,b}.png'), /対応していない/);
});

test('eager globs become static imports, lazy ones dynamic imports, missing ones an empty object', async () => {
  const root = await tree({'app/part.tsx': '', 'app/view.ts': ''});
  const file = join(root, 'app', 'view.ts');
  const out = expandOptionalImports(file, [
    "const a = import.meta.glob('./part.tsx', { eager: true, import: 'default' });",
    "const b = import.meta.glob('./part.tsx');",
    "const c = import.meta.glob('./gone.tsx', { eager: true });",
    "const d = import.meta.glob('./part.tsx', { eager: true });",
  ].join('\n'));
  assert.match(out, /^import \{ default as __optionalUi0 \} from "\.\/part\.tsx";/);
  assert.match(out, /import \* as __optionalUi1 from "\.\/part\.tsx";/);
  assert.match(out, /const a = \(\{"\.\/part\.tsx": __optionalUi0\}\);/);
  assert.match(out, /const b = \(\{"\.\/part\.tsx": \(\) => import\("\.\/part\.tsx"\)\}\);/);
  assert.match(out, /const c = \(\{\}\);/);
  assert.equal(expandOptionalImports(file, 'const plain = 1;'), undefined);
  assert.throws(() => expandOptionalImports(file, "import.meta.glob('./part.tsx', { query: '?raw' })"), /対応していない差し込みの指定/);
});

test('CSS order follows ESM evaluation: static imports depth first, a file after its imports, dynamic imports left out', () => {
  const css = name => ({path: `harness-css-file:/r/src/${name}.css`, kind: 'import-statement'});
  const inputs = {
    'src/main.tsx': {imports: [css('base'), {path: 'src/app.tsx', kind: 'import-statement'}, {path: 'src/lazy.tsx', kind: 'dynamic-import'}, css('last')]},
    'src/app.tsx': {imports: [{path: 'src/shared.tsx', kind: 'import-statement'}, css('app')]},
    'src/shared.tsx': {imports: [css('shared'), css('base')]},
    'src/lazy.tsx': {imports: [css('lazy')]},
    'src/render.tsx': {imports: [css('shared'), css('render')]},
  };
  for (const name of ['base', 'app', 'shared', 'lazy', 'last', 'render']) inputs[`harness-css-file:/r/src/${name}.css`] = {imports: []};
  assert.deepEqual(cssOrder({inputs}, '/r', ['src/main.tsx', 'src/render.tsx']),
    {'src/base.css': 0, 'src/shared.css': 1, 'src/app.css': 2, 'src/last.css': 3, 'src/render.css': 4});
});

test('server parts: files located by new URL(…, import.meta.url or a variable holding it) that exist, research sources, never tests', async () => {
  const root = await tree({
    'src/server/optionalThing.ts': "const a = new URL('./parts/paidPart.ts', import.meta.url); const b = new URL('./parts/absent.ts', import.meta.url);\nconst c = new URL('../core/x.ts', import.meta.url);\nexport const at = (metaUrl) => new URL('./parts/viaVariable.ts', metaUrl);",
    'src/server/parts/paidPart.ts': '', 'src/server/parts/viaVariable.ts': '', 'src/core/x.ts': '',
    'src/server/optionalThing.test.ts': "new URL('./parts/fromTest.ts', import.meta.url)", 'src/server/parts/fromTest.ts': '',
    'src/server/thumbnail/researchSource.ts': '', 'src/server/sequence/components.ts': '',
  });
  assert.deepEqual(findServerParts(root), ['src/core/x.ts', 'src/server/parts/paidPart.ts', 'src/server/parts/viaVariable.ts', 'src/server/sequence/components.ts', 'src/server/thumbnail/researchSource.ts']);
});
