import type { Plugin } from 'esbuild';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import ts from 'typescript';

/** The isolated browser fixture bundles the same fixed-path optional imports without Vite. */
export const esbuildOptionalUiForTest: Plugin = {
  name: 'fixed-path-optional-ui',
  setup(build) {
    build.onLoad({ filter: /[/\\]src[/\\]app[/\\].*\.tsx?$/ }, async ({ path }) => {
      const original = await readFile(path, 'utf8');
      if (!original.includes('import.meta.glob')) return;
      const source = ts.createSourceFile(path, original, ts.ScriptTarget.Latest, true);
      const imports: string[] = [];
      const replacements: { start: number; end: number; text: string }[] = [];
      function visit(node: ts.Node) {
        if (!ts.isCallExpression(node) || node.expression.getText(source) !== 'import.meta.glob') {
          ts.forEachChild(node, visit);
          return;
        }
        const [file, options] = node.arguments;
        if (!file || !ts.isStringLiteral(file) || !file.text.startsWith('./') || /[*?{}\[\]]/.test(file.text)
          || (options && !ts.isObjectLiteralExpression(options))) throw new Error(`Standalone optional import is not a fixed path in ${path}`);
        const key = JSON.stringify(file.text);
        let value = '{}';
        if (existsSync(resolve(dirname(path), file.text))) {
          const property = (name: string) => options?.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText(source) === name);
          const importOption = property('import');
          const imported = importOption && ts.isPropertyAssignment(importOption) && ts.isStringLiteral(importOption.initializer) ? importOption.initializer.text : undefined;
          const eager = property('eager');
          if (eager && ts.isPropertyAssignment(eager) && eager.initializer.kind === ts.SyntaxKind.TrueKeyword) {
            const binding = `__optionalUi${imports.length}`;
            imports.push(imported ? `import { ${imported} as ${binding} } from ${key};` : `import * as ${binding} from ${key};`);
            value = `{${key}: ${binding}}`;
          } else {
            value = `{${key}: () => import(${key})${imported ? `.then(module => module[${JSON.stringify(imported)}])` : ''}}`;
          }
        }
        replacements.push({ start: node.getStart(source), end: node.end, text: `(${value})` });
      }
      visit(source);
      let contents = original;
      for (const { start, end, text } of replacements.reverse()) contents = contents.slice(0, start) + text + contents.slice(end);
      return { contents: imports.join('\n') + '\n' + contents, loader: extname(path) === '.tsx' ? 'tsx' : 'ts', resolveDir: dirname(path) };
    });
  },
};
