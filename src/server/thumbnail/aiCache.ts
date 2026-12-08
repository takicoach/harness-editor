import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export const THUMBNAIL_AI_CACHE_LIMITS = { files: 50, bytes: 200 * 1024 * 1024 } as const;
/** 枚数に数えるファイルと、消す時に一緒に消す同伴ファイルの決め（省略すれば全部を 1 つと数え、同伴なし）。 */
export interface EvictUnit { counts?: (name: string) => boolean; companion?: (name: string) => string | null }
/**
 * .harness/cache/thumbnail-ai/ を上限まで古い順に消す。keep が真のファイル（作業中の依頼の画像）は消さない。
 * unit を渡すと、枚数は counts が真のファイルだけを数え、消す時は companion の名前のファイルも一緒に消す（容量にはその分も入れて引く。返すのは消した全部の名前）。
 */
export async function evictThumbnailAiCache(directory: string, keep: (name: string) => boolean, limits: { files: number; bytes: number } = THUMBNAIL_AI_CACHE_LIMITS, unit: EvictUnit = {}): Promise<string[]> {
  const counts = unit.counts ?? (() => true);
  const entries = await Promise.all((await readdir(directory)).map(async name => ({ name, info: await stat(join(directory, name)).catch(() => null) })));
  const files = entries.filter(entry => entry.info?.isFile()).map(entry => ({ name: entry.name, size: entry.info!.size, mtime: entry.info!.mtimeMs })).sort((a, b) => a.mtime - b.mtime);
  const sizes = new Map(files.map(file => [file.name, file.size]));
  let count = files.filter(file => counts(file.name)).length, bytes = files.reduce((sum, file) => sum + file.size, 0);
  const removed: string[] = [], gone = new Set<string>();
  for (const file of files) {
    if (count <= limits.files && bytes <= limits.bytes) break;
    if (gone.has(file.name) || keep(file.name)) continue;
    const mate = unit.companion?.(file.name) ?? null, names = mate !== null && mate !== file.name && sizes.has(mate) && !gone.has(mate) ? [file.name, mate] : [file.name];
    for (const name of names) {
      await unlink(join(directory, name)).catch(() => undefined);
      removed.push(name); gone.add(name); bytes -= sizes.get(name)!;
    }
    if (counts(file.name)) count -= 1;
  }
  return removed;
}
