import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build, version } from 'esbuild';

// Run from repository root: node src/core/sequence/__fixtures__/ownership-v1-reader/regenerate.mjs
// Only this maintenance script reads Git; runtime tests import the committed bundle directly.
const baselineSHA = '6a0fd5133537faf5f8940908a648499625e1fbe0';
const root = process.cwd(), folder = path.dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile), inputs = new Map();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const source = async file => (await exec('git', ['show', `${baselineSHA}:${file}`], { cwd: root, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 })).stdout;
const plugin = {
  name: 'frozen-product-source',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, async args => {
      if (args.pluginData?.dependency || (args.namespace === 'file' && args.kind !== 'entry-point')) return;
      if (args.kind !== 'entry-point' && !args.path.startsWith('.')) {
        return builder.resolve(args.path, { resolveDir: root, kind: 'import-statement', pluginData: { dependency: true } });
      }
      const base = path.posix.normalize(args.kind === 'entry-point' ? args.path : path.posix.join(path.posix.dirname(args.importer), args.path));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
        try { const bytes = await source(candidate); inputs.set(candidate, bytes); return { path: candidate, namespace: 'baseline' }; } catch (error) {
          if (!error.stderr?.toString().includes('does not exist') && !error.stderr?.toString().includes('exists on disk, but not in')) throw error;
        }
      }
      throw new Error(`Cannot resolve baseline source ${base}`);
    });
    builder.onLoad({ filter: /.*/, namespace: 'baseline' }, args => ({ contents: inputs.get(args.path), loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts' }));
    builder.onLoad({ filter: /node_modules\/.*\.[cm]?js$/, namespace: 'file' }, async args => {
      const bytes = await readFile(args.path); inputs.set(path.relative(root, args.path), bytes);
      return { contents: bytes, loader: 'js', resolveDir: path.dirname(args.path) };
    });
  },
};
// Preserve dependency string values while emitting escaped strings instead of
// literal multiline templates (which otherwise contain trailing whitespace).
const result = await build({ entryPoints: ['src/core/sequence/validate.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true, legalComments: 'none', supported: { 'template-literal': false }, write: false, plugins: [plugin] });
const output = result.outputFiles[0].contents;
const dependencies = {};
for (const name of ['zod', '@noble/hashes']) {
  const packageFile = `node_modules/${name}/package.json`, bytes = await readFile(path.join(root, packageFile));
  dependencies[name] = { version: JSON.parse(bytes).version, packageFile, sha256: sha256(bytes) };
}
await writeFile(path.join(folder, 'reader.mjs'), output);
await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ baselineSHA, bundler: { name: 'esbuild', version }, dependencies,
  command: 'node src/core/sequence/__fixtures__/ownership-v1-reader/regenerate.mjs',
  options: { entryPoint: 'src/core/sequence/validate.ts', bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true, legalComments: 'none', supported: { 'template-literal': false } },
  inputs: Object.fromEntries([...inputs].sort(([a], [b]) => a.localeCompare(b)).map(([file, bytes]) => [file, sha256(bytes)])),
  output: { file: 'reader.mjs', sha256: sha256(output) },
  regenerationScript: { file: 'regenerate.mjs', sha256: sha256(await readFile(fileURLToPath(import.meta.url))) },
  baselinePackageLockSHA256: sha256(await source('package-lock.json')),
}, null, 2) + '\n');
console.log(`Frozen ${inputs.size} product inputs (${version}), reader SHA256 ${sha256(output)}`);
