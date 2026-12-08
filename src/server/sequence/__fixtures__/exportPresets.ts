export interface BaselinePreset {
  /** pattern: an FFmpeg lavfi source (default testsrc2). */
  source: { width: number; height: number; fps: number; seconds: number; keyint: number; bframes: number; pattern?: string };
  output: { width: number; height: number; fps: { num: number; den: number } };
  /** Cuts of the main source on the main track, consecutive unless startFrame is given. sourceIn is seconds as a fraction. */
  clips: Array<{ frames: number; sourceIn: { num: number; den: number }; note: string; startFrame?: number }>;
  /** The layers a real project has on top of the cuts (compositeDocument). The main source is then open-GOP. */
  composite?: { overlay: BaselinePreset['source'] };
  /** A component caption over the cuts from frame 0 to the end that enters (opacity and translate, still from its
   * frame 24) and then holds: a page that saw it enter must draw the held caption exactly as a page that did not
   * (enteringCaption, parallel-export step 7). */
  enteringCaption?: true;
  /** Words of a synthetic transcript of the source. It draws nothing; it gives the saved
   * input.json the weight of a long edit (a 46-minute talk is about 10,000 words), so
   * reading, checking and planning the input cost what they cost in a real project. */
  transcriptWords: number;
  /** Export setting (output size relative to the project). */
  resolution: 'full' | '1080p' | '720p';
  timeoutMs: number;
}
/** full: the slow real case in miniature. 2.7K decoded RGBA is 16.3 MB, so the default
 * 64 MiB decoded-frame cache holds 4 frames. small: the same cuts for the tool's own test. */
export const presets: Record<'full' | 'small' | 'composite' | 'history', BaselinePreset> = {
  full: {
    source: { width: 2688, height: 1512, fps: 60, seconds: 60, keyint: 60, bframes: 3 },
    output: { width: 1920, height: 1080, fps: { num: 30000, den: 1001 } }, resolution: 'full', timeoutMs: 90 * 60_000, transcriptWords: 11_000,
    clips: [
      { frames: 1050, sourceIn: { num: 0, den: 1 }, note: '60→29.97 の1000コマ超・最初のコマ・GOP を多数またぐ' },
      { frames: 60, sourceIn: { num: 91, den: 2 }, note: '先へ飛ぶカット（45.5秒、GOP の途中から次の GOP へ）' },
      { frames: 60, sourceIn: { num: 49, den: 4 }, note: '同じ素材への戻りカット（12.25秒、GOP の途中から）' },
      { frames: 30, sourceIn: { num: 589, den: 10 }, note: '素材の終わり近く（58.9秒）・書き出しの最後のコマ' },
    ],
  },
  small: {
    source: { width: 320, height: 180, fps: 60, seconds: 8, keyint: 30, bframes: 3 },
    output: { width: 256, height: 144, fps: { num: 30000, den: 1001 } }, resolution: 'full', timeoutMs: 5 * 60_000, transcriptWords: 1000,
    clips: [
      { frames: 120, sourceIn: { num: 0, den: 1 }, note: '頭から' },
      { frames: 20, sourceIn: { num: 11, den: 2 }, note: '先へ飛ぶカット' },
      { frames: 20, sourceIn: { num: 5, den: 4 }, note: '戻りカット' },
      { frames: 10, sourceIn: { num: 37, den: 5 }, note: '終わり近く' },
    ],
  },
  /** What the real project has and full lacks (parallel-export design, step 2): an open-GOP main source with
   * cuts starting on leading pictures (RASL, display 60k-3..60k-1 with keyint 60 and 3 B-frames), a crossfade,
   * a LUT and a colour grade, a second video layer, a glass caption (backdrop-filter blur) over video
   * and a semi-transparent caption. 450 frames: a few minutes. */
  composite: {
    source: { width: 2688, height: 1512, fps: 60, seconds: 30, keyint: 60, bframes: 3 },
    output: { width: 1920, height: 1080, fps: { num: 30000, den: 1001 } }, resolution: 'full', timeoutMs: 30 * 60_000, transcriptWords: 1000,
    composite: { overlay: { width: 1920, height: 1080, fps: 60, seconds: 20, keyint: 60, bframes: 3, pattern: 'testsrc' } }, enteringCaption: true,
    clips: [
      { frames: 180, sourceIn: { num: 0, den: 1 }, startFrame: 0, note: 'LUT（強さ 0.6）。60→29.97・最初のコマ' },
      { frames: 165, sourceIn: { num: 1198, den: 60 }, startFrame: 165, note: '前のカットと 15 コマのクロスフェード。頭は先行フレーム（表示 1198）' },
      { frames: 120, sourceIn: { num: 538, den: 60 }, startFrame: 330, note: '戻りカット。頭は先行フレーム（表示 538）。カラー補正' },
    ],
  },
  /** small's cuts at 640×360 under the entering caption: drawing must not depend on the frames a page drew before. */
  history: {
    source: { width: 320, height: 180, fps: 60, seconds: 8, keyint: 30, bframes: 3 },
    output: { width: 640, height: 360, fps: { num: 30000, den: 1001 } }, resolution: 'full', timeoutMs: 5 * 60_000, transcriptWords: 1000, enteringCaption: true,
    clips: [
      { frames: 120, sourceIn: { num: 0, den: 1 }, note: '頭から' },
      { frames: 20, sourceIn: { num: 11, den: 2 }, note: '先へ飛ぶカット' },
      { frames: 20, sourceIn: { num: 5, den: 4 }, note: '戻りカット' },
      { frames: 10, sourceIn: { num: 37, den: 5 }, note: '終わり近く' },
    ],
  },
};
export type PresetName = keyof typeof presets;
