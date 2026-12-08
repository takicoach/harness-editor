import { statSync } from 'node:fs';
import { HttpError } from './http';
import { importServerModule, prebuiltPartState } from './optionalPart';

export type StartupPart<T> =
  | { state: 'missing' }
  | { state: 'broken'; cause: unknown }
  | { state: 'ready'; module: T };

/** Packaged sources are local to the server and have a fixed inventory for its lifetime. */
export function packagedFile(file: string | undefined): StartupPart<string> {
  if (!file) return { state: 'missing' };
  try {
    if (!statSync(file).isFile()) return { state: 'missing' };
    // 配布版の束では、ある部品は束に登録されているはず（未登録は記録され、読み込みは importServerModule が断る）。
    prebuiltPartState(file);
    return { state: 'ready', module: file };
  }
  catch (cause) {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { state: 'missing' } : { state: 'broken', cause };
  }
}

export function partHasFunctions(value: unknown, ...names: string[]): boolean {
  return !!value && typeof value === 'object' && names.every(name => typeof (value as Record<string, unknown>)[name] === 'function');
}

/** Evaluate and initialize the optional module before the server starts handling requests. */
export async function initializePart<T>(file: StartupPart<string>, initialize: (module: unknown) => T): Promise<StartupPart<T>> {
  if (file.state !== 'ready') return file;
  try {
    return { state: 'ready', module: initialize(await importServerModule(file.module)) };
  }
  catch (cause) {
    console.error('[sme] 同梱の部品を読み込めません:', cause);
    return { state: 'broken', cause };
  }
}

export function startPart<T>(file: StartupPart<string>, validate: (module: T) => boolean): Promise<StartupPart<T>> {
  return initializePart(file, module => {
    const candidate = module as T;
    if (!validate(candidate)) throw new Error('同梱部品の入口が欠けています');
    return candidate;
  });
}

export function partFailure(part: Exclude<StartupPart<unknown>, { state: 'ready' }>, message: string, reason?: string): HttpError {
  return part.state === 'missing' ? new HttpError(404, message, { reason })
    : new HttpError(503, '同梱の部品を読み込めませんでした。アプリを入れ直してください', { reason, cause: part.cause });
}
