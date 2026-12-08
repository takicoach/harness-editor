import {readFile} from 'node:fs/promises';
import {createRequire, registerHooks} from 'node:module';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const proModules = [
  ['src/server/sequence/prprojArtifact.ts', ['writePrprojArtifact', 'precheckPrproj']],
  ['src/server/projectImport/prprojImport.ts', ['listPrprojSequencesAt', 'createPrprojProject']],
];

async function loadCompiledTelop(root, bytes, allowedImports, frameRuntime) {
  const require = createRequire(join(root, 'package.json'));
  const url = `data:text/javascript;base64,${Buffer.from(bytes).toString('base64')}`;
  const hook = registerHooks({resolve(specifier, context, next) {
    if (context.parentURL !== url) return next(specifier, context);
    if (!allowedImports.has(specifier)) throw new Error('追加のテロップに対応していない依存があります');
    const path = specifier === '@harness/frame-runtime' ? frameRuntime : require.resolve(specifier);
    return next(pathToFileURL(path).href, context);
  }});
  try {
    if (typeof (await import(url)).Telop !== 'function') throw new Error('追加のテロップを読み込めません');
  } finally { hook.deregister(); }
}

/**
 * Only the parent supplies this list, from the file set that it just verified.
 * frameRuntime: the shared runtime the compiled telop imports (the TS source under tsx, the prebuilt bundle otherwise).
 */
export async function probePaidPluginParts(root, probes, load = file => import(pathToFileURL(file).href),
  {frameRuntime = join(root, 'src/captureRuntime/index.ts')} = {}) {
  if (!Array.isArray(probes) || !probes.length) throw new Error('パックの確認項目がありません');
  for (const {id, files} of probes) {
    if (id === 'harness.pro') {
      let checked = false;
      for (const [path, exports] of proModules) {
        if (!files.includes(path)) continue;
        const part = await load(join(root, path));
        if (exports.some(name => typeof part[name] !== 'function')) throw new Error('追加した機能を読み込めません');
        checked = true;
      }
      // An additional feature can use this startup entry without shipping the project interchange parts.
      if (files.includes('src/server/proFeatures/startup.ts')) {
        const part = await load(join(root, 'src/server/proFeatures/startup.ts'));
        if (part.ready !== true) throw new Error('追加した機能を読み込めません');
        checked = true;
      }
      if (!checked) throw new Error('追加した機能を確認できません');
    } else if (id === 'harness.telop') {
      const descriptors = files.filter(path => /^src\/server\/[^/]+\/textStylePack\.json$/.test(path));
      if (!descriptors.length) throw new Error('追加のテロップを確認できません');
      const {parseInstalledTextStylePackInfo} = await load(join(root, 'src/core/sequence/installedTextStylePack.ts'));
      const {compileSequenceComponent, SHARED_COMPONENT_MODULES} = await load(join(root, 'src/server/sequence/components.ts'));
      for (const path of descriptors) {
        const folder = dirname(path);
        if (!files.includes(folder + '/Telop.tsx') || !files.includes(folder + '/manifest.json'))
          throw new Error('追加のテロップのファイルがそろっていません');
        const descriptor = parseInstalledTextStylePackInfo(JSON.parse(await readFile(join(root, path), 'utf8')));
        const catalog = JSON.parse(await readFile(join(root, folder, 'manifest.json'), 'utf8'));
        if (!Array.isArray(catalog) || catalog.length !== descriptor.count) throw new Error('追加のテロップの一覧が一致しません');
        const bytes = await compileSequenceComponent(join(root, folder), 'Telop.tsx', 'Telop');
        await loadCompiledTelop(root, bytes, SHARED_COMPONENT_MODULES, frameRuntime);
      }
    } else throw new Error('追加したパックの種類が不明です');
  }
}
