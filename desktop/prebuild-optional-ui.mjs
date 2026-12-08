// 画面の差し込み（import.meta.glob）を、束ねる時点のファイルの有無で展開する esbuild の部品。
// Vite の開発サーバーと同じ答えを返す: 無いファイルは {}、eager は静的 import、それ以外は () => import()。
// ワイルドカードは「*」を含むパスの区切りごとに読み、見つかった順ではなく名前順に並べる（Vite の結果も名前順で使っている）。
import {existsSync, readdirSync, statSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import ts from 'typescript';

const wildcard = /[*?{}[\]]/;

function segmentPattern(segment) {
  if (/[?{}[\]]/.test(segment)) throw new Error(`対応していない差し込みの書き方です: ${segment}`);
  return new RegExp(`^${segment.split('*').map(part => part.replace(/[.+^$()|\\]/g, '\\$&')).join('[^/]*')}$`);
}

/** pattern は './' か '../' で始まる相対パス。返すのは pattern と同じ書き方の相対パス（存在するファイルだけ）。 */
export function expandOptionalPattern(fromDir, pattern) {
  if (!/^\.\.?\//.test(pattern)) throw new Error(`差し込みは相対パスで書いてください: ${pattern}`);
  if (!wildcard.test(pattern)) {
    const file = resolve(fromDir, pattern);
    return existsSync(file) && statSync(file).isFile() ? [pattern] : [];
  }
  const parts = pattern.split('/');
  let found = [{rel: [], abs: fromDir}];
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    const next = [];
    for (const item of found) {
      if (part === '.' || part === '..' || !wildcard.test(part)) {
        const abs = resolve(item.abs, part);
        if (existsSync(abs) && (last ? statSync(abs).isFile() : statSync(abs).isDirectory())) next.push({rel: [...item.rel, part], abs});
        continue;
      }
      const matcher = segmentPattern(part);
      let entries = [];
      try { entries = readdirSync(item.abs, {withFileTypes: true}); } catch { continue; }
      for (const entry of entries) {
        if (entry.name === 'node_modules' || !matcher.test(entry.name)) continue;
        if (last ? !entry.isFile() : !entry.isDirectory()) continue;
        next.push({rel: [...item.rel, entry.name], abs: join(item.abs, entry.name)});
      }
    }
    found = next;
  }
  return found.map(item => item.rel.join('/')).sort();
}

/** ファイルの中の import.meta.glob(...) を展開したソースを返す（無ければ undefined）。 */
export function expandOptionalImports(path, original) {
  if (!original.includes('import.meta.glob')) return undefined;
  const source = ts.createSourceFile(path, original, ts.ScriptTarget.Latest, true);
  const imports = [];
  const replacements = [];
  const visit = node => {
    if (!ts.isCallExpression(node) || node.expression.getText(source) !== 'import.meta.glob') { ts.forEachChild(node, visit); return; }
    const [file, options] = node.arguments;
    if (!file || !ts.isStringLiteral(file) || (options && !ts.isObjectLiteralExpression(options)))
      throw new Error(`差し込みは文字列の相対パスで書いてください: ${path}`);
    const property = name => options?.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(source) === name);
    for (const item of options?.properties ?? []) {
      const name = ts.isPropertyAssignment(item) ? item.name.getText(source) : '';
      if (!['eager', 'import'].includes(name)) throw new Error(`対応していない差し込みの指定です（${name || item.getText(source)}）: ${path}`);
    }
    const importOption = property('import');
    const imported = importOption && ts.isStringLiteral(importOption.initializer) ? importOption.initializer.text : undefined;
    if (importOption && imported === undefined) throw new Error(`import の指定は文字列で書いてください: ${path}`);
    const eagerOption = property('eager');
    const eager = eagerOption?.initializer.kind === ts.SyntaxKind.TrueKeyword;
    if (eagerOption && !eager && eagerOption.initializer.kind !== ts.SyntaxKind.FalseKeyword) throw new Error(`eager は true か false で書いてください: ${path}`);
    const entries = expandOptionalPattern(dirname(path), file.text).map(rel => {
      const key = JSON.stringify(rel);
      if (eager) {
        const binding = `__optionalUi${imports.length}`;
        imports.push(imported ? `import { ${imported} as ${binding} } from ${key};` : `import * as ${binding} from ${key};`);
        return `${key}: ${binding}`;
      }
      return `${key}: () => import(${key})${imported ? `.then(module => module[${JSON.stringify(imported)}])` : ''}`;
    });
    replacements.push({start: node.getStart(source), end: node.end, text: `({${entries.join(', ')}})`});
  };
  visit(source);
  let contents = original;
  for (const {start, end, text} of replacements.reverse()) contents = contents.slice(0, start) + text + contents.slice(end);
  return imports.join('\n') + '\n' + contents;
}

const loaders = {'.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.jsx': 'jsx', '.mjs': 'js'};

/** src の下の画面のコードだけを対象にする（node_modules は触らない）。 */
export function optionalUiPlugin() {
  return {
    name: 'harness-optional-ui',
    setup(build) {
      build.onLoad({filter: /[/\\]src[/\\].*\.(tsx?|jsx?|mjs)$/}, async ({path}) => {
        if (/[/\\]node_modules[/\\]/.test(path)) return undefined;
        const original = await readFile(path, 'utf8');
        const contents = expandOptionalImports(path, original);
        if (contents === undefined) return undefined;
        return {contents, loader: loaders[extname(path)], resolveDir: dirname(path)};
      });
    },
  };
}
