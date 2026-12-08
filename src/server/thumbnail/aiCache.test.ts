import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evictThumbnailAiCache } from './aiCache';

let directory = '';
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });
function fill(names: string[], bytes = 10) {
  directory = mkdtempSync(join(tmpdir(), 'thumb-ai-cache-'));
  names.forEach((name, index) => { const file = join(directory, name); writeFileSync(file, Buffer.alloc(bytes)); utimesSync(file, 1000 + index, 1000 + index); });
}
describe('evictThumbnailAiCache', () => {
  it('枚数の上限を超えたら古い順に消す', async () => {
    fill(['a-1.jpg', 'a-2.jpg', 'a-3.jpg', 'a-4.jpg']);
    expect(await evictThumbnailAiCache(directory, () => false, { files: 2, bytes: 1e9 })).toEqual(['a-1.jpg', 'a-2.jpg']);
    expect(readdirSync(directory).sort()).toEqual(['a-3.jpg', 'a-4.jpg']);
  });
  it('容量の上限でも消す。作業中の依頼の画像は古くても残す', async () => {
    fill(['busy-1.jpg', 'old-1.jpg', 'old-2.jpg', 'new-1.jpg'], 100);
    expect(await evictThumbnailAiCache(directory, name => name.startsWith('busy-'), { files: 50, bytes: 250 })).toEqual(['old-1.jpg', 'old-2.jpg']);
    expect(readdirSync(directory).sort()).toEqual(['busy-1.jpg', 'new-1.jpg']);
  });
  it('unit: 枚数は counts が真のファイルだけを数え、消す時は同伴のファイルも一緒に消して容量から引く（返すのは消した全部の名前）', async () => {
    // 3 組（jpg 10 バイト＋json 1 バイト）。枚数の上限 2 は jpg の数。
    directory = mkdtempSync(join(tmpdir(), 'thumb-ai-cache-'));
    ['a', 'b', 'c'].forEach((id, index) => {
      writeFileSync(join(directory, `${id}.jpg`), Buffer.alloc(10)); writeFileSync(join(directory, `${id}.json`), Buffer.alloc(1));
      utimesSync(join(directory, `${id}.jpg`), 1000 + index, 1000 + index); utimesSync(join(directory, `${id}.json`), 1000 + index, 1000 + index);
    });
    const unit = { counts: (name: string) => name.endsWith('.jpg'), companion: (name: string) => (name.endsWith('.jpg') ? name.replace(/\.jpg$/, '.json') : null) };
    const keep = (name: string) => !name.endsWith('.jpg');
    expect(await evictThumbnailAiCache(directory, keep, { files: 3, bytes: 1e9 }, unit)).toEqual([]);
    expect(await evictThumbnailAiCache(directory, keep, { files: 2, bytes: 1e9 }, unit)).toEqual(['a.jpg', 'a.json']);
    expect(readdirSync(directory).sort()).toEqual(['b.jpg', 'b.json', 'c.jpg', 'c.json']);
    // 容量: 残り 22 バイト。21 以下にするには b 組（11 バイト）を消す。jpg だけの 20 を基準にすると消し過ぎ・消し足りないのどちらかになる。
    expect(await evictThumbnailAiCache(directory, keep, { files: 50, bytes: 22 }, unit)).toEqual([]);
    expect(await evictThumbnailAiCache(directory, keep, { files: 50, bytes: 21 }, unit)).toEqual(['b.jpg', 'b.json']);
    // keep が真なら消さない（その分、上限を超えたままになる）。
    expect(await evictThumbnailAiCache(directory, () => true, { files: 0, bytes: 0 }, unit)).toEqual([]);
    expect(readdirSync(directory).sort()).toEqual(['c.jpg', 'c.json']);
  });
});
