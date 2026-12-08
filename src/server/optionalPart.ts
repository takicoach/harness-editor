import { stat } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UnresponsiveFileError, watchedFs } from './sequence/fsWatch';

type PrebuiltGlobals = { __harnessRuntimeRoot?: string; __harnessServerParts?: Record<string, () => Promise<unknown>>; __harnessUnregisteredParts?: string[] };

/**
 * 配布版の束で動いている時、runtime の src の部品が束に登録されているか。束でない時（開発・試験）や runtime の外のファイルは 'outside'。
 * 未登録の部品は記録する（試験が起動時の一覧を見る）。
 */
export function prebuiltPartState(file: string): { state: 'registered'; load: () => Promise<unknown> } | { state: 'unregistered'; key: string } | { state: 'outside' } {
  const globals = globalThis as PrebuiltGlobals;
  const { __harnessRuntimeRoot: root, __harnessServerParts: parts } = globals;
  if (!root || !parts) return { state: 'outside' };
  const key = relative(root, file).split(sep).join('/');
  if (Object.hasOwn(parts, key)) return { state: 'registered', load: parts[key]! };
  if (!key.startsWith('src/')) return { state: 'outside' };
  (globals.__harnessUnregisteredParts ??= []).includes(key) || globals.__harnessUnregisteredParts.push(key);
  return { state: 'unregistered', key };
}

/** 部品のファイルがあるかの確かめを待つ上限（一覧の応答が待つので短く）。 */
const PART_CHECK_MS = 5000;

/**
 * サーバーの .ts を読み込む。素の Node が拡張子なしの相対 import を解決できない場合や、
 * 型の除去だけでは扱えない構文に出会った場合は tsx 経由で読み直す。
 */
export async function importServerModule(file: string): Promise<unknown> {
  // 配布版の束（desktop/prebuild.mjs）は、束ねた時にあった任意部品を runtime からの相対パスで登録している。束の中の同じ実体を使う。
  // 束に無い src の部品は、起動ごとの TS 変換（tsx）に回さず誤りにする（同じ部品を二重に読み、状態を共有しない事故を防ぐ）。
  const prebuilt = prebuiltPartState(file);
  if (prebuilt.state === 'registered') return prebuilt.load();
  if (prebuilt.state === 'unregistered') throw new Error(`束に登録されていない部品です: ${prebuilt.key}（desktop/prebuild.mjs の findServerParts）`);
  const href = pathToFileURL(file).href;
  try { return await import(href); }
  catch (error) {
    if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNKNOWN_FILE_EXTENSION', 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')) throw error;
    let tsImport: typeof import('tsx/esm/api').tsImport;
    // tsx の無い配布物では、部品の中の依存が欠けた本当の誤りを「tsx が無い」に置き換えずに見せる
    try { ({ tsImport } = await import('tsx/esm/api')); } catch { throw error; }
    return tsImport(href, import.meta.url);
  }
}

/**
 * 部品のファイルがあるかで有無を決め、選ばれた時だけ読み込む（公開の側から除く側を静的に import しない。公開版にはファイルが無い）。
 * vite の import.meta.glob はサーバーでは使えない（デスクトップ版は素の Node＋tsx で、npm run edit は esbuild で設定を読むので、どちらも変換されない）。
 * missing は「部品が無い」時に投げる誤り（呼び手ごとの文言・種類）。
 */
export function optionalPartAt<T>(file: string, missing: () => Error, deps: { stat?: (path: string) => Promise<unknown>; limitMs?: number; unreadable?: () => Error } = {}): { available(): Promise<boolean>; load(): Promise<T> } {
  const check = deps.stat ?? stat, limitMs = deps.limitMs ?? PART_CHECK_MS;
  let found: Promise<boolean> | undefined, loaded: Promise<T> | undefined, unreadable = false;
  // 無いと分かった答え（ENOENT・ENOTDIR）だけ覚える。応答しない・権限が無いなど「ある（かもしれない）のに確かめられない」時は「無い」と答えるが覚えず、
  // load は missing ではなく unreadable で断る（無い物と取り違えない）。
  const available = () => (found ??= watchedFs('stat', file, () => check(file), { limitMs }).then(() => { unreadable = false; return true; }, error => {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') { unreadable = false; return false; }
    unreadable = true; found = undefined;
    if (!(error instanceof UnresponsiveFileError)) console.error('[sme] 部品のファイルを確かめられません:', error);
    return false;
  }));
  return {
    available,
    async load() {
      // 最後の守り: 画面は部品が無いと項目を出さない。古い画面・直接の依頼で来た時だけここで断る
      if (!(await available())) throw unreadable && deps.unreadable ? deps.unreadable() : missing();
      return (loaded ??= (importServerModule(file) as Promise<T>).catch(error => { loaded = undefined; throw error; }));
    },
  };
}
