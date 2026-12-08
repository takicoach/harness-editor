/**
 * 競合の調べ物の提供元（計画 4）。src/server/<フォルダ>/researchSource.ts があれば default export を読み込む（無い配布物では 0 個）。
 * 本体は提供元の名前を持たない。提供元は合言葉の扱い・通信・返事の読み取り・設定の API を自分で持つ。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type ResearchUnavailableReason = 'not-configured' | 'bad-key' | 'unreachable' | 'unreadable' | 'no-candidates';
export interface ResearchVideo { videoId: string; title: string; channelId: string; channelTitle: string; views: number; efficiency: number; publishedAt: string; isShort: boolean; thumbnailUrl: string }
export interface ResearchQuery { days: number; limit: number; minEfficiency: number; excludeShorts: boolean }
export type ResearchFind = { ok: true; videos: ResearchVideo[]; ownChannelId: string | null } | { ok: false; reason: ResearchUnavailableReason; message: string };
export interface ResearchSource {
  id: string; label: string; imageHost: string;
  find(query: ResearchQuery, signal: AbortSignal): Promise<ResearchFind>;
  handleApi?(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
}
const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const isSource = (value: unknown): value is ResearchSource => {
  const item = value as ResearchSource | null;
  return !!item && typeof item.id === 'string' && /^[a-z0-9-]{1,40}$/.test(item.id) && typeof item.label === 'string' && typeof item.imageHost === 'string' && typeof item.find === 'function';
};
/**
 * 提供元の .ts を読み込む。配布版の束（desktop/prebuild.mjs）は束ねた時にあった提供元を登録しているので、その実体を使う。
 * 素の Node が拡張子なしの相対 import を解決できない場合や、型の除去だけでは扱えない構文に出会った場合は tsx 経由で読み直す。
 * このファイル自体も素の Node で読めるよう、相対 import を持たない。
 */
async function importSource(file: string): Promise<{ default?: unknown }> {
  const { __harnessRuntimeRoot: root, __harnessServerParts: parts } = globalThis as { __harnessRuntimeRoot?: string; __harnessServerParts?: Record<string, () => Promise<unknown>> };
  const key = root ? relative(root, file).split(sep).join('/') : '';
  if (parts && Object.hasOwn(parts, key)) return await parts[key]!() as { default?: unknown };
  const href = pathToFileURL(file).href;
  try { return await import(href) as { default?: unknown }; }
  catch (error) {
    if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')) throw error;
    let tsImport: typeof import('tsx/esm/api').tsImport;
    try { ({ tsImport } = await import('tsx/esm/api')); } catch { throw error; }
    return await tsImport(href, import.meta.url) as { default?: unknown };
  }
}
let cached: Promise<ResearchSource[]> | null = null;
export function loadResearchSources(serverDir = SERVER_DIR): Promise<ResearchSource[]> {
  const load = async () => {
    const found: ResearchSource[] = [];
    for (const name of readdirSync(serverDir).sort()) {
      const file = join(serverDir, name, 'researchSource.ts');
      if (!existsSync(file)) continue;
      try { const module = await importSource(file); if (isSource(module.default)) found.push(module.default); }
      catch { console.error(`[research] 調べ物の提供元を読み込めませんでした: ${name}`); }
    }
    return found;
  };
  if (serverDir !== SERVER_DIR) return load();
  return cached ??= load();
}
