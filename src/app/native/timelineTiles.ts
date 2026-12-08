/**
 * 波形とコマ絵を固定幅のタイルに分ける（タイムラインを滑らかにする 段階 1-4・1-5・.sdd/tl-gpu/AUDIT.md §4）。
 *
 * 前は波形・コマ絵の取得の鍵が「描く範囲そのもの」で、描く範囲が区画（scrollBand.ts）をまたぐたびに全部の鍵が変わり、取り直して
 * 描き直していた。今はクリップの頭から数えた固定幅のタイル（ズームの段階ごとに決まるコマ数）を単位にし、鍵は「ズームの段階 × タイル番号」。
 * 送っても見えているタイルの鍵は変わらず、新しく見えたタイルだけを取りに行く。ズームの段階が変わると鍵が変わる。
 */
import {waveformViewport,type WaveformViewport} from './waveformViewport';

/** 1 枚のタイルの幅の目安（px）。コマ絵 4 枚ぶん（STRIP_THUMB_PX 80）。 */
export const TIMELINE_TILE_PX = 320;
/** 1 回の波形の要求の分割数の上限（サーバの MAX_WAVEFORM_BINS と同じ）。 */
export const WAVEFORM_REQUEST_MAX_BINS = 2400;

/** ズームの段階: 1 枚のタイルのコマ数（幅が TIMELINE_TILE_PX 以下で最大）と、その波形の分割数（1px に 1 つ以上）。 */
export interface TileGrid { frames: number; bins: number }

export function tileGrid(pixels: number): TileGrid | null {
  if (!Number.isFinite(pixels) || pixels <= 0) return null;
  // 切り捨て: 1 枚は TIMELINE_TILE_PX 以下なので、コマ絵は 1 枚に 4 つまで（STRIP_THUMB_PX で切り上げても 5 つにならない）。
  const frames = Math.max(1, Math.floor(TIMELINE_TILE_PX / pixels + 1e-9));
  return {frames, bins: Math.max(1, Math.min(WAVEFORM_REQUEST_MAX_BINS, Math.ceil(frames * pixels - 1e-9)))};
}

/** 鍵の「ズームの段階 × タイル番号」の部分。 */
export const tileStageKey = (grid: TileGrid, index: number) => `${grid.frames}/${grid.bins}@${index}`;

/**
 * クリップ（表示の start コマ目から duration コマ）の、見える範囲（送り量 scrollLeft・幅 viewportWidth・名前欄 labelWidth）に掛かる
 * タイルの番号 first〜last と、それが覆うクリップの中のコマ from〜to（終わりはクリップの終わりで切る）。見えなければ null。
 */
export function tileRange(start: number, duration: number, pixels: number, scrollLeft: number, viewportWidth: number, labelWidth: number):
  {first: number; last: number; from: number; to: number} | null {
  const visible = waveformViewport(start, duration, pixels, scrollLeft, viewportWidth, labelWidth), grid = tileGrid(pixels);
  if (!visible || !grid) return null;
  const first = Math.floor(visible.startFrame / grid.frames), last = Math.floor((visible.startFrame + visible.frameCount - 1) / grid.frames);
  return {first, last, from: first * grid.frames, to: Math.min(duration, (last + 1) * grid.frames)};
}

/** 足りないタイルの番号（昇順）を、隣どうしをまとめた要求の範囲 [最初, 最後] に分ける。1 要求の分割数は上限を越えない。 */
export function waveformTileRuns(missing: readonly number[], binsPerTile: number): Array<[number, number]> {
  const most = Math.max(1, Math.floor(WAVEFORM_REQUEST_MAX_BINS / Math.max(1, binsPerTile))), runs: Array<[number, number]> = [];
  for (const index of missing) {
    const run = runs.at(-1);
    if (run && index === run[1] + 1 && index - run[0] < most) run[1] = index; else runs.push([index, index]);
  }
  return runs;
}

/**
 * 目盛りのうち描く範囲（名前欄を除いた送り量の座標 left〜right px）に入る番号 first〜last。文字が右へはみ出すので前後に 1 つずつ足す。
 * 画面がまだ測れていない（right <= left）時は全部。
 */
export function visibleRulerTicks(stepFrames: number, pixels: number, left: number, right: number, count: number): {first: number; last: number} {
  const all = {first: 0, last: count - 1}, step = stepFrames * pixels;
  if (!(right > left) || !(step > 0)) return all;
  return {first: Math.max(0, Math.floor(left / step) - 1), last: Math.min(count - 1, Math.ceil(right / step) + 1)};
}

/** タイルの頭から frameCount コマを覆う分割の数（終わりの欠けたタイルは端数を切り上げ）。 */
export const tileBinsNeeded = (frameCount: number, grid: TileGrid) => Math.ceil(frameCount * grid.bins / grid.frames - 1e-9);

/**
 * タイルで取る波形の canvas の範囲。見える範囲に掛かるタイルを丸ごと覆い（送ってもタイルの組が同じなら同じ値）、列はタイルの分割を
 * そのまま並べる（2400 列を越える時だけ canvas の上でまとめる）。見えなければ null。
 */
export function waveformTileViewport(start: number, duration: number, pixels: number, scrollLeft: number, viewportWidth: number, labelWidth: number): WaveformViewport | null {
  const range = tileRange(start, duration, pixels, scrollLeft, viewportWidth, labelWidth), grid = tileGrid(pixels);
  if (!range || !grid) return null;
  const frameCount = range.to - range.from, need = tileBinsNeeded(frameCount, grid);
  return {startFrame: range.from, frameCount, left: range.from * pixels, width: frameCount * pixels, bins: Math.max(1, Math.min(WAVEFORM_REQUEST_MAX_BINS, need)),
    tiles: {frames: grid.frames, bins: grid.bins, first: range.first, last: range.last}};
}

interface WaveformBinLike { peak: number; rms: number; samples: number }
/**
 * canvas の列ごとの値。タイルの分割を頭から並べた need 個を width 列へ写す（同じ数なら 1 対 1）。まとめる時は列に掛かる分割の peak の最大と、
 * サンプル数で重みを付けた rms（2 乗の平均の平方根）。まだ届いていないタイルの列は null（描かない）。
 */
export function waveformColumns(tiles: ReadonlyArray<readonly WaveformBinLike[] | undefined>, binsPerTile: number, need: number, width: number):
  Array<{peak: number; rms: number} | null> {
  const at = (index: number) => tiles[Math.floor(index / binsPerTile)]?.[index % binsPerTile], columns: Array<{peak: number; rms: number} | null> = [];
  for (let column = 0; column < width; column++) {
    // 列の範囲 [column, column+1) × need/width に少しでも掛かる分割を全部入れる（短い山を、境目の外れた列で落とさない）。
    const from = Math.floor(column * need / width + 1e-9), to = Math.max(from + 1, Math.ceil((column + 1) * need / width - 1e-9));
    let peak = 0, energy = 0, samples = 0, missing = false;
    for (let index = from; index < to; index++) {
      const bin = at(index);if (!bin) {missing = true; break;}
      peak = Math.max(peak, bin.peak); energy += bin.rms * bin.rms * bin.samples; samples += bin.samples;
    }
    if (missing) {columns.push(null); continue;}
    columns.push(to - from === 1 ? {peak: at(from)!.peak, rms: at(from)!.rms} : {peak, rms: samples ? Math.sqrt(energy / samples) : 0});
  }
  return columns;
}

interface WaveformRequestLike {
  rate: {num: number; den: number}; sourceIn: {num: number; den: number}; fps: {num: number; den: number};
  startFrame: number; frameCount: number; clipFrames: number; bins: number;
}
const floorDiv = (num: bigint, den: bigint) => num >= 0n ? num / den : -((-num + den - 1n) / den);
/**
 * タイルの要求はクリップの終わりを越える。サーバ（server/sequence/waveform.ts）は区間の全サンプル数で rms を割り、クリップの外はエネルギーに
 * 入れないので、終わりを跨ぐ区間は外の分だけ薄く出る。区間ごとにクリップの中（0〜clipFrames コマ）のサンプル数をサーバと同じ有理数の床で数え、
 * rms をそれで割り直す（samples も中の数に。外だけの区間は 0）。クリップの中に収まる区間は同じ物を返す。渡した配列は変えない。
 */
export function clipWaveformBins<T extends WaveformBinLike>(request: WaveformRequestLike, sampleRate: number, bins: readonly T[]): T[] {
  const divisor = BigInt(request.bins), {sourceIn, rate, fps} = request, clipEnd = BigInt(request.clipFrames) * divisor;
  const sampleAt = (frame: bigint) => floorDiv(
    (BigInt(sourceIn.num) * BigInt(rate.den) * BigInt(fps.num) * divisor + frame * BigInt(fps.den) * BigInt(sourceIn.den) * BigInt(rate.num)) * BigInt(sampleRate),
    BigInt(sourceIn.den) * BigInt(rate.num) * BigInt(fps.num) * divisor);
  return bins.map((bin, i) => {
    const a = BigInt(request.startFrame) * divisor + BigInt(request.frameCount) * BigInt(i), b = a + BigInt(request.frameCount);
    if (a >= 0n && b <= clipEnd) return bin;
    const from = a < 0n ? 0n : a, to = b > clipEnd ? clipEnd : b, inside = from < to ? Number(sampleAt(to) - sampleAt(from)) : 0;
    if (inside <= 0) return {...bin, peak: 0, rms: 0, samples: 0};
    return {...bin, rms: bin.samples > 0 ? bin.rms * Math.sqrt(bin.samples / inside) : 0, samples: inside};
  });
}
