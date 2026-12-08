import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveFfmpegBin } from '../resolveFfmpeg';
import { importSequenceAsset } from '../sequence/assets';
import { createCutoutTool } from './cutoutTool';

const work = mkdtempSync(join(tmpdir(), 'cutout-e2e-'));
// 外の HARNESS_CUTOUT に引きずられないよう env は空で、組み立て先はこの試験の一時フォルダ。
const tool = createCutoutTool({ env: {}, cacheDir: join(work, 'cache') }), state = tool.availability();
const reason = state.available ? '' : state.message;
if (!state.available && process.env.HARNESS_REQUIRE_CUTOUT_E2E === '1') throw new Error(`人物の切り抜きの検証には macOS 14 以上と swiftc が必要です（${reason}）`);
const ffmpeg = resolveFfmpegBin(), ffmpegBin = ffmpeg.ok ? ffmpeg.bin : '', DEMO = resolve('scripts/guide-assets/demo-golf.mp4'), hasDemo = ffmpeg.ok && existsSync(DEMO);
afterAll(() => rmSync(work, { recursive: true, force: true }));
const pngHeader = (file: string) => { const bytes = readFileSync(file); return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] }; };
const ready = async () => { const value = await tool.ensure(); if (!value.available) throw new Error(value.message); return value.bin; };

describe.skipIf(!state.available)(`人物の切り抜きの実行ファイル（本物の Vision）${state.available ? '' : ` — 飛ばす: ${reason}`}`, () => {
  it('初回に組み立てて --check が通り、2 回目は組み立て直さない', async () => {
    const bin = await ready(), built = statSync(bin).mtimeMs;
    expect(bin.startsWith(join(work, 'cache'))).toBe(true);
    expect(await tool.ensure()).toEqual({ available: true, bin });
    expect(statSync(bin).mtimeMs).toBe(built);
  }, 300_000);
  it.skipIf(!hasDemo)('人物が写るコマ: 同じ大きさの透過 PNG と見比べの JPEG を作り、人物の範囲を返す。素材として取り込める', async () => {
    const bin = await ready(), frame = join(work, 'person.png'), output = join(work, 'cut.png'), compare = join(work, 'compare.jpg');
    execFileSync(ffmpegBin, ['-v', 'error', '-y', '-ss', '5', '-i', DEMO, '-frames:v', '1', frame]);
    const result = await tool.run({ bin, input: frame, output, compare, signal: new AbortController().signal });
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    expect([result.width, result.height]).toEqual([540, 960]);
    expect(result.people).toBeGreaterThanOrEqual(1);
    // 人物は画面の中央あたりに立つ（scratch の実測: x 205・幅 119・高さ 537）。
    expect(result.bounds.x).toBeGreaterThan(100);
    expect(result.bounds.x + result.bounds.width).toBeLessThan(450);
    expect(result.bounds.height).toBeGreaterThan(300);
    expect(pngHeader(output)).toEqual({ width: 540, height: 960, colorType: 6 });
    expect([...readFileSync(compare).subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const project = join(work, 'project'); mkdirSync(project);
    const asset = await importSequenceAsset(project, output, '切り抜き.png');
    expect(asset.kind).toBe('image');
    expect(existsSync(join(project, asset.file))).toBe(true);
  }, 120_000);
  it.skipIf(!ffmpeg.ok)('人物のいない画像でも前景の物（灰色の地に赤い四角）があれば、物を人物として返さず NO_PERSON にする', async () => {
    const bin = await ready(), box = join(work, 'box.png'), output = join(work, 'box-cut.png');
    execFileSync(ffmpegBin, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:s=1280x720,drawbox=x=500:y=200:w=280:h=280:color=red:t=fill', '-frames:v', '1', box]);
    expect(await tool.run({ bin, input: box, output, compare: join(work, 'box-compare.jpg'), signal: new AbortController().signal }))
      .toEqual({ ok: false, code: 'NO_PERSON', message: '人物が見つかりません' });
    expect(existsSync(output)).toBe(false);
  }, 120_000);
  it.skipIf(!ffmpeg.ok)('人物のいない画像は NO_PERSON（終了コード 2）で、出力を作らない', async () => {
    const bin = await ready(), gray = join(work, 'gray.png'), output = join(work, 'gray-cut.png');
    execFileSync(ffmpegBin, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360', '-frames:v', '1', gray]);
    expect(await tool.run({ bin, input: gray, output, compare: join(work, 'gray-compare.jpg'), signal: new AbortController().signal }))
      .toEqual({ ok: false, code: 'NO_PERSON', message: '人物が見つかりません' });
    expect(existsSync(output)).toBe(false);
  }, 120_000);
});
