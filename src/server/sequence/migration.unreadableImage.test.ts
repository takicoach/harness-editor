import {afterAll, afterEach, beforeAll, beforeEach, expect, it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {serializeInsertImageData} from '../../core/insertImageData';
import {serializeInsertVideoData} from '../../core/insertVideoData';
import {copyLegacyTemplateProject} from '../../../tests/fixtures/legacyTemplateProject';
import {resolveFfmpegBin} from '../resolveFfmpeg';
import {SequenceStore} from './store';
import {legacyInputFingerprint, migrateSequenceProject, prepareLegacySequenceSnapshot} from './migration';

// 旧形式の案件の移行で、読めない画像が 1 枚あっても移行を止めない。
// - 読めない画像は外して移行を続け、外したファイルを知らせる（どのファイルかを文言に出す）。
// - 元の旧形式のファイル（画像そのものと旧案件のデータ）は消さず、書き換えない。
// 読めない画像の実物は sample-project の public/images/sample.png と同じ 16 バイトの文字列。
const STUB = Buffer.from('stub-image-file\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

let mediaRoot: string, root: string, project: string;
beforeAll(async () => {
  mediaRoot = await mkdtemp(join(tmpdir(), 'harness-unreadable-image-media-'));
  const ffmpeg = resolveFfmpegBin(); if (!ffmpeg.ok) throw new Error(ffmpeg.message);
  execFileSync(ffmpeg.bin, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', join(mediaRoot, 'main.mp4')]);
}, 15000);
afterAll(async () => { await rm(mediaRoot, {recursive: true, force: true}); });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-unreadable-image-')); project = join(root, 'case');
  copyLegacyTemplateProject(project);
  const config = await readFile(join(project, 'src/videoConfig.ts'), 'utf8');
  await writeFile(join(project, 'src/videoConfig.ts'), config.replace('DURATION_FRAMES = 1500', 'DURATION_FRAMES = 60'));
  await writeFile(join(project, 'src/テロップテンプレート/telopData.ts'), 'export const telopData = [];');
  await writeFile(join(project, 'transcript.json'), JSON.stringify({durationMs: 2000, words: [], segments: []}));
  await mkdir(join(project, 'public/images'), {recursive: true});
  await copyFile(join(mediaRoot, 'main.mp4'), join(project, 'public/main.mp4'));
  await writeFile(join(project, 'public/images/good.png'), PNG);
  await writeFile(join(project, 'public/images/sample.png'), STUB);
  const images = [{id: 1, startFrame: 0, endFrame: 30, file: 'good.png', type: 'plain' as const, scale: 1},
    {id: 2, startFrame: 30, endFrame: 60, file: 'sample.png', type: 'photo' as const, scale: 1}];
  await writeFile(join(project, 'src/InsertImage/insertImageData.ts'), serializeInsertImageData(null, images)!);
});
afterEach(async () => { await rm(root, {recursive: true, force: true}); });

it('leaves out an unreadable image, names it in a notice, and keeps the old files untouched', async () => {
  const fingerprint = await legacyInputFingerprint(project);
  const data = await readFile(join(project, 'src/InsertImage/insertImageData.ts'));
  const result = await migrateSequenceProject(project, 'unreadable-image');
  const images = result.document.clips.filter(c => c.content.kind === 'image');
  expect(images.map(c => c.content.kind === 'image' ? c.content.legacyId : null)).toEqual([1]);
  expect(result.document.rendering?.staticFiles?.['images/good.png']).toBeDefined();
  expect(result.document.rendering?.staticFiles?.['images/sample.png']).toBeUndefined();
  expect(result.notices.filter(n => n.includes('images/sample.png'))).toHaveLength(1);
  expect(result.notices.find(n => n.includes('images/sample.png'))).toMatch(/外して移行しました/);
  expect(result.notices.some(n => n.includes('good.png'))).toBe(false);
  // 画面が知らせるのは外した画像だけ（API の skippedImages）。
  expect(result.skippedImages).toEqual([{id: 2, file: 'sample.png'}]);
  // 移行は保存されている（読めない画像のために止まらない）。
  expect(new SequenceStore(project).load()?.document.clips.filter(c => c.content.kind === 'image')).toHaveLength(1);
  // 元の旧形式のファイルは消さず、書き換えない（差し替えてから使い直せるように）。
  expect(await readFile(join(project, 'public/images/sample.png'))).toEqual(STUB);
  expect(await readFile(join(project, 'src/InsertImage/insertImageData.ts'))).toEqual(data);
  expect(await legacyInputFingerprint(project)).toBe(fingerprint);
});

it('shows the same draft (without the unreadable image) before saving', async () => {
  const draft = await prepareLegacySequenceSnapshot(project);
  expect(draft.document.clips.filter(c => c.content.kind === 'image')).toHaveLength(1);
  expect(draft.notices.some(n => n.includes('images/sample.png'))).toBe(true);
  expect(new SequenceStore(project).load()).toBeNull();
});

it('still stops on an unreadable video insert, and says which file it was', async () => {
  // 画像はどちらも読める状態にして、挿入映像だけを壊す。
  await writeFile(join(project, 'public/images/sample.png'), PNG);
  await writeFile(join(project, 'public/broken.mp4'), STUB);
  const videoData = serializeInsertVideoData(null, [{id: 7, startFrame: 0, endFrame: 30, file: 'broken.mp4', sourceInFrame: 0}]);
  await mkdir(join(project, 'src/InsertVideo'), {recursive: true});
  await writeFile(join(project, 'src/InsertVideo/insertVideoData.ts'), videoData!);
  await expect(migrateSequenceProject(project, 'unreadable-video')).rejects.toThrow(/broken\.mp4/);
  expect(new SequenceStore(project).load()).toBeNull();
  expect(await readFile(join(project, 'public/broken.mp4'))).toEqual(STUB);
});
