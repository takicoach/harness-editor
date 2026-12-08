import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addReference, recentAnalyses, referenceFolder, referenceOrientation, ReferenceError, referenceSummary, listReferences, saveAnalysis, saveYoutubeImage, tidyYoutube, YOUTUBE_LIMITS, youtubeImage } from './references';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
let root: string, work: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'refs-root-')); work = mkdtempSync(join(tmpdir(), 'refs-work-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });
const temp = (name: string, bytes: Buffer) => { const file = join(work, name); writeFileSync(file, bytes); return file; };

describe('参考の置き場', () => {
  it('向きはキャンバスで決め、正方形と縦は縦型', () => {
    expect(referenceOrientation({ width: 1280, height: 720 })).toBe('landscape');
    expect(referenceOrientation({ width: 1080, height: 1920 })).toBe('portrait');
    expect(referenceOrientation({ width: 1080, height: 1080 })).toBe('portrait');
  });
  it('置き場は案件置き場の .harness/thumbnail-references/横型・縦型・分析', () => {
    expect(referenceFolder(root, 'landscape')).toBe(join(root, '.harness', 'thumbnail-references', '横型'));
    expect(referenceFolder(root, 'portrait')).toBe(join(root, '.harness', 'thumbnail-references', '縦型'));
    expect(referenceFolder(root, 'analysis')).toBe(join(root, '.harness', 'thumbnail-references', '分析'));
  });
  it('画像を入れると向きの置き場に入り、拡張子は中身に合わせる。同じ名前は (2) を付ける', async () => {
    const first = await addReference(root, 'landscape', temp('a', PNG), '競合A.jpg');
    expect(first.name).toBe('競合A.png');
    const second = await addReference(root, 'landscape', temp('b', PNG), '競合A.png');
    expect(second.name).toBe('競合A (2).png');
    expect(readdirSync(referenceFolder(root, 'landscape')).sort()).toEqual(['競合A (2).png', '競合A.png']);
    expect(readFileSync(first.path)).toEqual(PNG);
  });
  it('名前の中の / や .. や制御文字は使わず、空なら「参考-日時」', async () => {
    const odd = await addReference(root, 'portrait', temp('c', JPEG), '../../etc/pass\nwd.jpeg');
    expect(odd.name).toBe('pass-wd.jpg');
    const blank = await addReference(root, 'portrait', temp('d', JPEG), '...');
    expect(blank.name).toMatch(/^参考-\d{8}-\d{6}\.jpg$/);
    expect(odd.path.startsWith(referenceFolder(root, 'portrait'))).toBe(true);
  });
  it('画像でない物と 20MB を超える物は断り、置き場に何も残さない', async () => {
    await expect(addReference(root, 'landscape', temp('e', Buffer.from('<svg></svg>')), 'x.png')).rejects.toMatchObject({ code: 'NOT_IMAGE' });
    const big = temp('f', Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]));
    await expect(addReference(root, 'landscape', big, 'big.png')).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(referenceSummary(root, 'landscape')).toMatchObject({ count: 0, bytes: 0 });
  });
  it('置き場がリンクなら使わない', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'refs-outside-'));
    try {
      mkdirSync(join(root, '.harness'), { recursive: true });
      symlinkSync(outside, join(root, '.harness', 'thumbnail-references'));
      await expect(addReference(root, 'landscape', temp('g', PNG), 'a.png')).rejects.toBeInstanceOf(ReferenceError);
      expect(readdirSync(outside)).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });
  it('数と容量は画像だけを数え、一覧は新しい順で上限まで', async () => {
    const a = await addReference(root, 'landscape', temp('h', PNG), 'a.png');
    const b = await addReference(root, 'landscape', temp('i', JPEG), 'b.jpg');
    writeFileSync(join(referenceFolder(root, 'landscape'), 'メモ.txt'), 'x');
    writeFileSync(join(referenceFolder(root, 'landscape'), '.DS_Store'), 'x');
    utimesSync(a.path, new Date('2026-10-01'), new Date('2026-10-01'));
    utimesSync(b.path, new Date('2026-10-02'), new Date('2026-10-02'));
    expect(referenceSummary(root, 'landscape')).toEqual({ orientation: 'landscape', folderName: '横型', count: 2, bytes: PNG.length + JPEG.length });
    expect(listReferences(root, 'landscape', 20).map(item => item.name)).toEqual(['b.jpg', 'a.png']);
    expect(listReferences(root, 'landscape', 1).map(item => item.name)).toEqual(['b.jpg']);
    expect(referenceSummary(root, 'portrait')).toMatchObject({ folderName: '縦型', count: 0, bytes: 0 });
  });
  it('分析は 分析/<日付>-<向き>-<テーマ>-<ID>.md に見出しと一緒に保存し、14 日以内の同じ向きだけを新しい順に返す', () => {
    const now = new Date('2026-10-14T03:00:00Z');
    const path = saveAnalysis(root, { orientation: 'landscape', theme: '飛距離 / ドライバー', body: '## 型 1\n人物は右', header: ['テーマ: 飛距離 / ドライバー', '調べた画像: a.png・b.jpg'], now, id: 'abc123' });
    expect(path).toBe(join(referenceFolder(root, 'analysis'), '2026-10-14-横型-飛距離-ドライバー-abc123.md'));
    expect(readFileSync(path, 'utf8')).toBe('# 競合のサムネの型（横型）\n\n- テーマ: 飛距離 / ドライバー\n- 調べた画像: a.png・b.jpg\n\n## 型 1\n人物は右\n');
    saveAnalysis(root, { orientation: 'landscape', theme: '古い', body: 'x', header: [], now: new Date('2026-09-20T03:00:00Z'), id: 'a1d111' });
    saveAnalysis(root, { orientation: 'portrait', theme: '縦の分析', body: 'x', header: [], now, id: 'b0b111' });
    expect(recentAnalyses(root, 'landscape', now)).toEqual([{ path, date: '2026-10-14', theme: '飛距離-ドライバー', ageDays: 0 }]);
  });
});

describe('YouTube の画像の置き場（計画 4）', () => {
  const video = (id: string) => ({ videoId: id, title: `題名 ${id}`, channelTitle: `チャンネル ${id}`, publishedAt: '2026-10-01T00:00:00Z' });
  it('置き場は .harness/thumbnail-references/youtube で、上限は 200 枚かつ 300MB', () => {
    expect(referenceFolder(root, 'youtube')).toBe(join(root, '.harness', 'thumbnail-references', 'youtube'));
    expect(YOUTUBE_LIMITS).toEqual({ files: 200, bytes: 300 * 1024 * 1024 });
  });
  it('saveYoutubeImage は youtube/<id>.jpg と <id>.json（題名・チャンネル・取得日時）を置き、youtubeImage の exists で取り直しを避けられる', () => {
    expect(youtubeImage(root, 'abcdef12345').exists).toBe(false);
    const path = saveYoutubeImage(root, video('abcdef12345'), JPEG);
    expect(path).toBe(join(referenceFolder(root, 'youtube'), 'abcdef12345.jpg'));
    expect(readFileSync(path)).toEqual(JPEG);
    expect(youtubeImage(root, 'abcdef12345')).toEqual({ path, exists: true });
    const note = JSON.parse(readFileSync(path.replace(/\.jpg$/, '.json'), 'utf8'));
    expect(note).toMatchObject({ videoId: 'abcdef12345', title: '題名 abcdef12345', channel: 'チャンネル abcdef12345', publishedAt: '2026-10-01T00:00:00Z' });
    expect(Number.isNaN(Date.parse(note.fetchedAt))).toBe(false);
    expect(readdirSync(referenceFolder(root, 'youtube')).sort()).toEqual(['abcdef12345.jpg', 'abcdef12345.json']);
  });
  it('動画の ID の形が正しくなければ断る（パスに使わない）', () => {
    for (const bad of ['', 'ab', '../../etc/passwd', 'a/b/c/d/e/f', 'a b c d e f', 'x'.repeat(21)]) expect(() => youtubeImage(root, bad)).toThrow(ReferenceError);
    expect(() => saveYoutubeImage(root, video('../evil'), JPEG)).toThrow(ReferenceError);
  });
  it('置き場がリンクなら使わない', () => {
    mkdirSync(join(root, '.harness', 'thumbnail-references'), { recursive: true });
    symlinkSync(work, join(referenceFolder(root, 'landscape', false), '..', 'youtube'));
    expect(() => youtubeImage(root, 'abcdef12345')).toThrow(ReferenceError);
  });
  it('tidyYoutube は枚数の上限を超えた分を古い順に消し、同じ名前の .json も消す。横型・縦型の画像は消さない', async () => {
    const mine = await addReference(root, 'landscape', temp('mine', PNG), '自分の競合.png');
    utimesSync(mine.path, new Date('2020-01-01'), new Date('2020-01-01'));
    const ids = ['video00001', 'video00002', 'video00003', 'video00004', 'video00005'];
    for (const [index, id] of ids.entries()) { const path = saveYoutubeImage(root, video(id), JPEG); const at = new Date(Date.UTC(2026, 9, 1, 0, index)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at); }
    const folder = referenceFolder(root, 'youtube');
    await tidyYoutube(root, { files: 1000, bytes: 1e9 });
    expect(readdirSync(folder)).toHaveLength(10);
    // 数えるのは .jpg の枚数だけ（同じ名前の .json は 1 組として一緒に消える）。3 枚以下になるまで古い .jpg から消える。
    await tidyYoutube(root, { files: 3, bytes: 1e9 });
    expect(readdirSync(folder).sort()).toEqual(['video00003.jpg', 'video00003.json', 'video00004.jpg', 'video00004.json', 'video00005.jpg', 'video00005.json']);
    expect(existsSync(mine.path)).toBe(true);
    expect(listReferences(root, 'landscape', 20).map(item => item.name)).toEqual(['自分の競合.png']);
  });
  it('tidyYoutube の本番の上限は 200 枚（.json の控えは数えない）。200 枚までは消さず、201 枚目で最古の 1 組だけを消す', async () => {
    const ids = Array.from({ length: 200 }, (_v, index) => `video${String(index).padStart(5, '0')}`);
    for (const [index, id] of ids.entries()) { const path = saveYoutubeImage(root, video(id), JPEG); const at = new Date(Date.UTC(2026, 9, 1, 0, 0, index)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at); }
    const folder = referenceFolder(root, 'youtube');
    await tidyYoutube(root);
    expect(readdirSync(folder).filter(name => name.endsWith('.jpg'))).toHaveLength(200);
    expect(readdirSync(folder).filter(name => name.endsWith('.json'))).toHaveLength(200);
    const path = saveYoutubeImage(root, video('video00200'), JPEG); const at = new Date(Date.UTC(2026, 9, 2)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at);
    await tidyYoutube(root);
    const left = readdirSync(folder);
    expect(left.filter(name => name.endsWith('.jpg'))).toHaveLength(200);
    expect(left.filter(name => name.endsWith('.json'))).toHaveLength(200);
    expect(youtubeImage(root, 'video00000').exists).toBe(false);
    expect(left).not.toContain('video00000.json');
    expect(youtubeImage(root, 'video00001').exists).toBe(true);
    expect(youtubeImage(root, 'video00200').exists).toBe(true);
  });
  it('tidyYoutube は keepVideoIds の動画を、古くても消さずに残す（今回の調べで使う画像が片付けで落ちない）', async () => {
    const ids = ['video00001', 'video00002', 'video00003', 'video00004'];
    for (const [index, id] of ids.entries()) { const path = saveYoutubeImage(root, video(id), JPEG); const at = new Date(Date.UTC(2026, 9, 1, 0, index)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at); }
    const folder = referenceFolder(root, 'youtube');
    await tidyYoutube(root, { files: 2, bytes: 1e9 }, ['video00001', 'video00002']);
    expect(readdirSync(folder).sort()).toEqual(['video00001.jpg', 'video00001.json', 'video00002.jpg', 'video00002.json']);
    await tidyYoutube(root, { files: 1, bytes: 1e9 }, ['video00001']);
    expect(readdirSync(folder).sort()).toEqual(['video00001.jpg', 'video00001.json']);
  });
  it('tidyYoutube は容量の上限を超えた分も古い順に消す', async () => {
    const ids = ['video00001', 'video00002', 'video00003'];
    for (const [index, id] of ids.entries()) { const path = saveYoutubeImage(root, video(id), JPEG); const at = new Date(Date.UTC(2026, 9, 1, 0, index)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at); }
    const folder = referenceFolder(root, 'youtube');
    const total = readdirSync(folder).reduce((sum, name) => sum + statSync(join(folder, name)).size, 0);
    await tidyYoutube(root, { files: 1000, bytes: total });
    expect(readdirSync(folder)).toHaveLength(6);
    await tidyYoutube(root, { files: 1000, bytes: total - 1 });
    expect(readdirSync(folder).sort()).toEqual(['video00002.jpg', 'video00002.json', 'video00003.jpg', 'video00003.json']);
  });
  it('置き場が無ければ何もしない', async () => {
    await expect(tidyYoutube(root)).resolves.toBeUndefined();
  });
});
