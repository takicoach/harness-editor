/**
 * サムネの AI の参考画像の置き場（計画 3）。案件置き場の .harness/thumbnail-references/ の 横型・縦型・分析（案件をまたいで使う）と、取得した YouTube の画像の youtube/（計画 4）。
 * 場所は常にここで決め、画面や AI からパスを受け取らない。置き場のフォルダが symlink なら使わない。利用者が入れた画像は自動では消さない。
 */
import { randomBytes } from 'node:crypto';
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { sniffImageType, type SniffedImageType } from '../imageSniff';
import { evictThumbnailAiCache } from './aiCache';

export type ReferenceOrientation = 'landscape' | 'portrait';
export const REFERENCE_DIR_NAMES = { landscape: '横型', portrait: '縦型' } as const;
const ANALYSIS_DIR = '分析';
export const REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
export const REFERENCE_RESEARCH_LIMIT = 20;
export const ANALYSIS_RECENT_DAYS = 14;
const EXTENSION: Readonly<Record<SniffedImageType, string>> = { png: '.png', jpeg: '.jpg', webp: '.webp' };
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;
const ORIENTATION_OF_NAME: Readonly<Record<string, ReferenceOrientation>> = { 横型: 'landscape', 縦型: 'portrait' };

export class ReferenceError extends Error {
  constructor(readonly code: 'NOT_IMAGE' | 'TOO_LARGE' | 'LINKED', message: string) { super(message); this.name = 'ReferenceError'; }
}
/** キャンバスの向き。幅が高さより大きければ横型、それ以外（縦・正方形）は縦型。 */
export function referenceOrientation(canvas: { width: number; height: number }): ReferenceOrientation {
  return canvas.width > canvas.height ? 'landscape' : 'portrait';
}
/** 置き場のフォルダ。create の時は作り、途中のフォルダが symlink なら断る。 */
export function referenceFolder(root: string, orientation: ReferenceOrientation | 'analysis' | 'youtube', create = false): string {
  const parts = ['.harness', 'thumbnail-references', orientation === 'analysis' ? ANALYSIS_DIR : orientation === 'youtube' ? 'youtube' : REFERENCE_DIR_NAMES[orientation]];
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let info: ReturnType<typeof lstatSync> | null = null;
    try { info = lstatSync(current); } catch { info = null; }
    if (info?.isSymbolicLink()) throw new ReferenceError('LINKED', '参考の保存先がリンクになっています。リンクを外してから使ってください');
    if (!info && create) mkdirSync(current);
  }
  return current;
}
/** 置き場に置く名前。basename・NFC・制御文字と区切りの除去・先頭の点の除去・80 字まで。拡張子は中身の種類に合わせる。 */
function referenceName(rawName: string, type: SniffedImageType, now = new Date()): string {
  const file = basename(rawName.replaceAll('\\', '/')).normalize('NFC'), base = file.slice(0, file.length - extname(file).length);
  const cleaned = base.replace(/[\u0000-\u001f\u007f/:*?"<>|]+/g, '-').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, 80);
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');
  return `${cleaned || `参考-${stamp}`}${EXTENSION[type]}`;
}
function readHead(file: string): Buffer {
  const head = Buffer.alloc(12), fd = openSync(file, 'r');
  try { return head.subarray(0, readSync(fd, head, 0, head.length, 0)); } finally { closeSync(fd); }
}
/** 受け取った一時ファイルを向きの置き場へ写す。同じ名前があれば「 (2)」から順に付ける。 */
export async function addReference(root: string, orientation: ReferenceOrientation, file: string, rawName: string): Promise<{ name: string; path: string }> {
  if (statSync(file).size > REFERENCE_MAX_BYTES) throw new ReferenceError('TOO_LARGE', '1 枚 20MB までです');
  const type = sniffImageType(readHead(file));
  if (!type) throw new ReferenceError('NOT_IMAGE', '画像（JPEG・PNG・WebP）だけ入れられます');
  const folder = referenceFolder(root, orientation, true), name = referenceName(rawName, type), ext = EXTENSION[type], stem = name.slice(0, -ext.length);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`, path = join(folder, candidate);
    try { copyFileSync(file, path, constants.COPYFILE_EXCL); return { name: candidate, path }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new ReferenceError('NOT_IMAGE', '同じ名前の画像が多すぎます。名前を変えて入れてください');
}
function images(root: string, orientation: ReferenceOrientation) {
  let folder: string;
  try { folder = referenceFolder(root, orientation); } catch { return []; }
  let names: string[];
  try { names = readdirSync(folder); } catch { return []; }
  return names.filter(name => !name.startsWith('.') && IMAGE_FILE.test(name)).flatMap(name => {
    const path = join(folder, name);
    try { const info = lstatSync(path); return info.isFile() ? [{ name, path, bytes: info.size, mtime: info.mtimeMs }] : []; } catch { return []; }
  });
}
export function referenceSummary(root: string, orientation: ReferenceOrientation) {
  const list = images(root, orientation);
  return { orientation, folderName: REFERENCE_DIR_NAMES[orientation], count: list.length, bytes: list.reduce((sum, item) => sum + item.bytes, 0) };
}
export function listReferences(root: string, orientation: ReferenceOrientation, limit: number) {
  return images(root, orientation).sort((a, b) => b.mtime - a.mtime).slice(0, limit)
    .map(({ name, path, bytes, mtime }) => ({ name, path, bytes, addedAt: new Date(mtime).toISOString() }));
}
const themeSlug = (theme: string) => theme.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^[.-]+|-+$/g, '').slice(0, 30) || 'テーマなし';
const localDate = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/** 分析の見出しの日時（この Mac の時刻・分まで）。ファイル名の日付と同じ時刻の取り方。 */
export const localDateTime = (iso: string) => { const at = new Date(iso); return `${localDate(at)} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; };
/** 分析を 分析/<日付>-<向き>-<テーマ>-<ID>.md に保存する。見出しの行は箇条書きにして先頭に置く。 */
export function saveAnalysis(root: string, input: { orientation: ReferenceOrientation; theme: string; body: string; header: string[]; now?: Date; id?: string }): string {
  const now = input.now ?? new Date(), id = input.id ?? randomBytes(3).toString('hex');
  const path = join(referenceFolder(root, 'analysis', true), `${localDate(now)}-${REFERENCE_DIR_NAMES[input.orientation]}-${themeSlug(input.theme)}-${id}.md`);
  const header = input.header.length ? `${input.header.map(line => `- ${line}`).join('\n')}\n\n` : '';
  writeFileSync(path, `# 競合のサムネの型（${REFERENCE_DIR_NAMES[input.orientation]}）\n\n${header}${input.body.trimEnd()}\n`, { flag: 'wx' });
  return path;
}
/** 同じ向きで ANALYSIS_RECENT_DAYS 日以内の分析（新しい順・最大 5 件）。日付は名前から読む。 */
export function recentAnalyses(root: string, orientation: ReferenceOrientation, now = new Date()) {
  let folder: string, names: string[];
  try { folder = referenceFolder(root, 'analysis'); names = readdirSync(folder); } catch { return []; }
  const today = Date.parse(`${localDate(now)}T00:00:00Z`);
  return names.flatMap(name => {
    const match = /^(\d{4}-\d{2}-\d{2})-(横型|縦型)-(.+)-([0-9a-f]{6})\.md$/.exec(name);
    if (!match || ORIENTATION_OF_NAME[match[2]!] !== orientation) return [];
    const ageDays = Math.round((today - Date.parse(`${match[1]}T00:00:00Z`)) / 86_400_000);
    return ageDays >= 0 && ageDays <= ANALYSIS_RECENT_DAYS ? [{ path: join(folder, name), date: match[1]!, theme: match[3]!, ageDays }] : [];
  }).sort((a, b) => a.ageDays - b.ageDays || b.path.localeCompare(a.path)).slice(0, 5);
}
export const YOUTUBE_LIMITS = { files: 200, bytes: 300 * 1024 * 1024 } as const;
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;
/** YouTube の画像の置き場の場所（video_id は形を確かめる）。 */
export function youtubeImage(root: string, videoId: string): { path: string; exists: boolean } {
  if (!VIDEO_ID.test(videoId)) throw new ReferenceError('NOT_IMAGE', '動画の ID の形が正しくありません');
  const path = join(referenceFolder(root, 'youtube', true), `${videoId}.jpg`);
  return { path, exists: existsSync(path) };
}
export function saveYoutubeImage(root: string, video: { videoId: string; title: string; channelTitle: string; publishedAt: string }, bytes: Buffer): string {
  const { path } = youtubeImage(root, video.videoId);
  writeFileSync(`${path}.tmp`, bytes); renameSync(`${path}.tmp`, path);
  writeFileSync(path.replace(/\.jpg$/, '.json'), JSON.stringify({ videoId: video.videoId, title: video.title, channel: video.channelTitle, publishedAt: video.publishedAt, fetchedAt: new Date().toISOString() }));
  return path;
}
/**
 * youtube/ を上限まで古い順に片付ける。数えるのは .jpg だけ（同じ名前の .json の控えは 1 組として一緒に消し、容量にはその分も入れる）。利用者が入れた画像の置き場には触れない。
 * keepVideoIds は今回の調べで使う動画。取得済みの画像は更新日時が古いままなので、片付けで消されて黙って結果から落ちないよう、消さずに残す。
 */
export async function tidyYoutube(root: string, limits: { files: number; bytes: number } = YOUTUBE_LIMITS, keepVideoIds: Iterable<string> = []): Promise<void> {
  let folder: string;
  try { folder = referenceFolder(root, 'youtube'); } catch { return; }
  if (!existsSync(folder)) return;
  const keepNames = new Set([...keepVideoIds].map(id => `${id}.jpg`));
  await evictThumbnailAiCache(folder, name => !name.endsWith('.jpg') || keepNames.has(name), limits,
    { counts: name => name.endsWith('.jpg'), companion: name => (name.endsWith('.jpg') ? name.replace(/\.jpg$/, '.json') : null) });
}
