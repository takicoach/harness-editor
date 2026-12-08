import {mediaSourceSampleAt} from './mediaSourceTime';
import {sampleVisualTransform} from './visualTransform';
import {planVideoSourceRegions,type VideoSourceRegion} from './videoSourceRegions';
import {clampVolumeLevel,volumeMultiplier} from './audioVolumeCurve';
import {enabledClipFilter} from './clipEnabled';
import { ATTACK_SECONDS, DUCK_GAIN, GAP_MERGE_SECONDS, RELEASE_SECONDS } from '../ducking';
import { SequenceError } from './errors';
import { clipEnd, effectFrameAt, sourceTimeAt, type SequenceClip, type SequenceDocument, type SequenceTransition } from './model';
import { addTime, compareTime, divideTime, multiplyTime, rational, subtractTime, timeNumber, type Rational } from './time';
import { canonicalSequence } from './validate';
import { withoutEditNotes } from './editNotes';

export interface PlannedVisual {
  clip: SequenceClip;
  sourceTime?: Rational;
  effectFrame: number;
  effectDuration: number;
  transform: { x: number; y: number; scale: number; rotation: number; opacity: number; flipH: boolean; flipV: boolean };
}
export interface PlannedTransition { transition: SequenceTransition; progress: number }
export interface PlannedFrame {
  frame: number;
  revision: number;
  visuals: PlannedVisual[];
  transitions: PlannedTransition[];
}
export interface SpeechRegion { startFrame: Rational; endFrame: Rational }

/** An immutable snapshot shared by UI, transport and an export job, without filesystem rereads. */
export class ScenePlan {
  readonly document: SequenceDocument;
  readonly speechRegions: readonly SpeechRegion[];
  readonly missingTranscripts: readonly string[];
  private readonly clipEnabled:ReturnType<typeof enabledClipFilter>;
  private readonly enabledClipIds:Set<string>;
  private readonly trackMix:Map<string,{gain:number;pan:number}>;
  private readonly order: Map<string, number>;
  readonly audibleClips: readonly SequenceClip[];
  /** 構築にかかった ms（操作→描画の計測用。共有キャッシュから返る時も最初の構築の値を持つ）。 */
  readonly buildMs: number;
  /** 発話区間を作る時に見た単語の延べ数（索引が効いているかの検査用。全走査なら 音声クリップ数 × 単語数）。 */
  readonly speechWordVisits: number;
  private readonly videoSourceWindows:ReadonlyMap<string,VideoSourceRegion>;

  constructor(document: SequenceDocument) {
    const started = performance.now();
    // 検証つきの正規形の写し。以前の parseSequence(serializeSequence(document)) は検証 2 回＋JSON 往復 2 回（実案件 3 MB で 82 ms）だった（第2弾）。
    // 書き出し・描画・学習は editNotes を見ない（設計）。計画の文書と内容ハッシュから外す。
    // 第3弾: 直前に計画した文書と同じ参照の部分（触っていないクリップ・transcripts など）は再検査を省く。画面が手元で適用した文書はそれらを共有する。
    const stripped = withoutEditNotes(document);
    // 同じ文書オブジェクトを（書き換えて）計画し直す呼び手には基準を使わない。editNotes がある文書は stripped が毎回別の外側オブジェクトになるので、
    // 比べるのは元の文書（Codex レビュー 2026-10-18 P2: 編集指示付きの文書を書き換えて再計画すると古い写しが返っていた）。
    this.document = freeze(canonicalSequence(stripped, lastPlannedSource === document ? undefined : lastPlanned)); lastPlanned = stripped; lastPlannedSource = document;
    this.videoSourceWindows=planVideoSourceRegions(this.document);
    this.clipEnabled=enabledClipFilter(this.document.tracks);
    this.enabledClipIds=new Set(this.document.clips.filter(this.clipEnabled).map(clip=>clip.id));
    this.order = new Map(this.document.tracks.map((t, i) => [t.id, i]));
    this.trackMix=new Map(this.document.tracks.flatMap(track=>track.mix?[[track.id,{gain:10**(track.mix.gainDb/20),pan:track.mix.pan}]]:[]));
    this.audibleClips = this.document.clips.filter(c => c.content.kind === 'audio' && !c.content.settings.muted && this.clipEnabled(c));
    const regions: SpeechRegion[] = [], missing: string[] = [];
    // 文字起こしごとに「開始で整列した単語＋終了の累積最大」の索引を 1 回作り、各クリップは自分の素材区間に重なる単語だけを見る
    // （以前は音声クリップごとに全単語を走査: 実案件 524 クリップ × 11,887 語。第1弾 ステップ19）。
    const indexes = new Map<string, WordIndex>(); let visits = 0;
    for (const clip of this.audibleClips) {
      const content = clip.content;
      if (content.kind !== 'audio' || (content.audioEffects?.treatmentRole??content.role) !== 'speech') continue;
      const transcript = this.document.transcripts.find(t => t.assetId === content.assetId && t.streamIndex === content.streamIndex);
      const exactSpeechTiming=content.direction!=='reverse'&&!content.rateRamp;
      if (!transcript||!exactSpeechTiming) {
        if(content.audioEffects?.treatmentRole==='speech')
          regions.push({startFrame:rational(clip.startFrame),endFrame:rational(clipEnd(clip))});
        else if(exactSpeechTiming)missing.push(clip.id);
        continue;
      }
      const sourceEnd = sourceTimeAt(clip, clipEnd(clip), this.document.fps);
      const key = `${content.assetId}\u0000${content.streamIndex}`;
      // 単語索引は単語の配列ごとに覚える（正規形の写しは trusted 経由で共有されるので、触っていない文字起こしの索引は作り直さない。第4弾）。
      // クリップ（写し。触っていなければ前の計画と同じオブジェクト）ごとの発話区間を覚え、単語配列と fps が同じなら再利用する（第5弾）。
      const cached = speechRegionsByClip.get(clip);
      if (cached && cached.words === transcript.words && compareTime(cached.fps, this.document.fps) === 0) { regions.push(...cached.regions); continue; }
      let index = indexes.get(key); if (!index) { index = wordIndexes.get(transcript.words); if (!index) { index = buildWordIndex(transcript.words); wordIndexes.set(transcript.words, index); } indexes.set(key, index); }
      const map = (time: Rational) => addTime(rational(clip.startFrame), multiplyTime(divideTime(subtractTime(time, content.sourceIn), content.rate), this.document.fps));
      const own: SpeechRegion[] = [];
      for (const word of wordsOverlapping(index, content.sourceIn, sourceEnd)) {
        visits++;
        const start = compareTime(word.start, content.sourceIn) < 0 ? content.sourceIn : word.start;
        const end = compareTime(word.end, sourceEnd) > 0 ? sourceEnd : word.end;
        if (compareTime(start, end) >= 0) continue;
        own.push({ startFrame: map(start), endFrame: map(end) });
      }
      speechRegionsByClip.set(clip, { words: transcript.words, fps: this.document.fps, regions: own });
      regions.push(...own);
    }
    this.speechWordVisits = visits;
    regions.sort((a, b) => compareTime(a.startFrame, b.startFrame));
    const merged: SpeechRegion[] = [], maxGap = multiplyTime(this.document.fps, rational(Math.round(GAP_MERGE_SECONDS * 1000), 1000));
    for (const region of regions) {
      const last = merged.at(-1);
      if (last && compareTime(subtractTime(region.startFrame, last.endFrame), maxGap) <= 0) {
        if (compareTime(region.endFrame, last.endFrame) > 0) last.endFrame = region.endFrame;
      } else merged.push({ ...region });
    }
    this.speechRegions = freeze(merged); this.missingTranscripts = Object.freeze(missing);
    this.buildMs = performance.now() - started;
  }

  frame(frame: number): PlannedFrame {
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= this.document.sequenceEndFrame) {
      throw new SequenceError('INVALID_TIME', 'フレームが出力範囲外です');
    }
    const active = this.document.clips.filter(c => c.content.kind !== 'audio' && this.clipEnabled(c)
      && c.startFrame <= frame && frame < clipEnd(c));
    active.sort((a, b) => this.order.get(a.trackId)! - this.order.get(b.trackId)! || a.startFrame - b.startFrame);
    const visuals: PlannedVisual[] = active.map(clip => {
      const effectFrame = timeNumber(effectFrameAt(clip, frame));
      const effectDuration = timeNumber(clip.clock.duration);
      return { clip, effectFrame, effectDuration,
        ...(clip.content.kind === 'video' ? { sourceTime: clip.content.heldSourceTime ?? mediaSourceSampleAt(clip, frame, this.document.fps) } : {}),
        transform: sampleVisualTransform(clip,frame) };
    });
    return { frame, revision: this.document.revision, visuals,
      transitions: this.document.transitions.filter(t => this.transitionEnabled(t) && t.startFrame <= frame && frame < t.startFrame + t.durationFrames)
        .map(transition => ({ transition, progress: (frame - transition.startFrame) / transition.durationFrames })) };
  }

  videoSourceWindow(clipId:string):VideoSourceRegion|undefined {return this.videoSourceWindows.get(clipId);}

  private transitionEnabled(transition:SequenceTransition):boolean {
    return this.enabledClipIds.has(transition.outClipId)&&(!transition.inClipId||this.enabledClipIds.has(transition.inClipId));
  }

  /** Continuous frame time is used here so audio gains are evaluated at each PCM sample. */
  audioPan(clip:SequenceClip):number{return this.trackMix.get(clip.trackId)?.pan??0;}

  audioGain(clip: SequenceClip, frame: number, sequenceEndFrame = this.document.sequenceEndFrame): number {
    const gain = this.audioGainWithoutDucking(clip, frame, sequenceEndFrame);
    return gain ? gain * this.duckFactor(clip, frame) : gain;
  }

  /** ダッキング（発話中に BGM を下げる）の倍率。音楽の音声クリップだけに掛かり、それ以外とダッキング切は 1。audioGain と、追加の編集配置へ焼く音量（volumeBake）が同じ式を使う。 */
  duckFactor(clip: SequenceClip, frame: number): number {
    if (!this.ducks(clip)) return 1;
    const fps = timeNumber(this.document.fps), minimum = DUCK_GAIN[this.document.ducking.strength];
    const attack = ATTACK_SECONDS * fps, release = RELEASE_SECONDS * fps;
    let duck = 1;
    for (const region of this.speechRegions) {
      const start = timeNumber(region.startFrame), end = timeNumber(region.endFrame);
      duck = Math.min(duck, speechDuckGain(frame, start, end, minimum, attack, release));
    }
    return duck;
  }

  /** Evaluate successive samples in ascending frame order. Each clip owns its cursor. */
  duckFactorCursor(clip: SequenceClip): (frame: number) => number {
    if (!this.ducks(clip)) return () => 1;
    const fps = timeNumber(this.document.fps), minimum = DUCK_GAIN[this.document.ducking.strength];
    const attack = ATTACK_SECONDS * fps, release = RELEASE_SECONDS * fps;
    let first = 0;
    return frame => {
      while (first < this.speechRegions.length && frame >= timeNumber(this.speechRegions[first]!.endFrame) + release) first++;
      let duck = 1;
      for (let i = first; i < this.speechRegions.length; i++) {
        const region = this.speechRegions[i]!, start = timeNumber(region.startFrame);
        if (frame < start - attack) break;
        duck = Math.min(duck, speechDuckGain(frame, start, timeNumber(region.endFrame), minimum, attack, release));
      }
      return duck;
    };
  }

  private ducks(clip: SequenceClip): boolean {
    return this.document.ducking.enabled && clip.content.kind === 'audio' &&
      (clip.content.audioEffects?.treatmentRole ?? clip.content.role) === 'music';
  }

  /** ダッキング（発話中に BGM を下げる）だけを除いた音量。受け渡し先の編集ソフトの XML 用（XML はダッキングを変換せず、報告で受け渡し先の編集ソフト側に付けるよう案内する）。 */
  /** `withTransitions` を false にすると、転換の上がり下がりを掛けない（クリップ自身のフェードと音量だけ）。 */
  /** `includeDisabledTrack` は、トラックの有効状態とクリップの音量を別に書く XML 用。 */
  audioGainWithoutDucking(clip: SequenceClip, frame: number, sequenceEndFrame = this.document.sequenceEndFrame, withTransitions = true, includeDisabledTrack = false): number {
    const content = clip.content;
    if (content.kind !== 'audio' || content.settings.muted || !(includeDisabledTrack ? clip.enabled !== false : this.clipEnabled(clip))
      || frame < clip.startFrame || frame >= clipEnd(clip) || frame < 0 || frame >= sequenceEndFrame) return 0;
    const settings = content.settings;
    const clock = timeNumber(clip.clock.offset) + (frame - clip.startFrame) * timeNumber(clip.clock.rate);
    const duration = timeNumber(clip.clock.duration), lengths = fadeLengths(settings, duration);
    const fadeIn = settings.fadeInFrames ? Math.max(0, Math.min(1, clock / lengths.fadeIn)) : 1;
    const fadeOut = settings.fadeOutFrames ? Math.max(0, Math.min(1, (duration - 1 - clock) / lengths.fadeOut)) : 1;
    let gain = 10 ** (settings.gainDb / 20) * volumeMultiplier(content.volumeCurve,clock) * Math.min(fadeIn, fadeOut) * (this.trackMix.get(clip.trackId)?.gain??1);
    for (const transition of withTransitions ? this.document.transitions : []) {
      if (transition.audioCurve === 'none' || !this.transitionEnabled(transition)) continue;
      if (frame < transition.startFrame || frame >= transition.startFrame + transition.durationFrames) continue;
      const progress = (frame - transition.startFrame) / transition.durationFrames;
      if (transition.outClipId === clip.id) gain *= transition.edge === 'in' ? progress : 1 - progress;
      else if (transition.inClipId === clip.id) gain *= progress;
    }
    return clampVolumeLevel(gain);
  }
}

function speechDuckGain(frame: number, start: number, end: number, minimum: number, attack: number, release: number): number {
  if (frame >= start && frame < end) return minimum;
  if (frame >= start - attack && frame < start) return 1 + (minimum - 1) * ((frame - start) / attack + 1);
  if (frame >= end && frame < end + release) return minimum + (1 - minimum) * (frame - end) / release;
  return 1;
}

/** フェードの長さ（クリップの時計の単位）。音量の評価（audioGain）と折れ点（audioFadeBreakFrames）が同じ値を使う。 */
function fadeLengths(settings: { fadeInFrames: number; fadeOutFrames: number }, duration: number) {
  return { fadeIn: Math.min(settings.fadeInFrames, duration), fadeOut: Math.min(settings.fadeOutFrames, duration) };
}
/**
 * audioGain のフェードが折れる位置（フェードインの始まり・終わり、フェードアウトの始まり・終わり、両方が重なる時の音量の山）を、
 * タイムラインの連続フレームで返す。分割・トリム・速度で変わったクリップの時計（offset・rate・duration）から逆算する。受け渡し先の編集ソフトの XML の標本点に使う。
 */
export function audioFadeBreakFrames(clip: SequenceClip): number[] {
  if (clip.content.kind !== 'audio') return [];
  const settings = clip.content.settings, duration = timeNumber(clip.clock.duration), offset = timeNumber(clip.clock.offset), rate = timeNumber(clip.clock.rate);
  const { fadeIn, fadeOut } = fadeLengths(settings, duration), clocks: number[] = [];
  if (settings.fadeInFrames) clocks.push(0, fadeIn);
  if (settings.fadeOutFrames) clocks.push(duration - 1 - fadeOut, duration - 1);
  // 重なると、音量（イン・アウトの小さい方）の山が 2 本の直線の交点にできる
  if (settings.fadeInFrames && settings.fadeOutFrames) { const peak = (duration - 1) * fadeIn / (fadeIn + fadeOut); if (peak < fadeIn && peak > duration - 1 - fadeOut) clocks.push(peak); }
  return clocks.map(clock => clip.startFrame + (clock - offset) / rate);
}
type TranscriptWord = SequenceDocument['transcripts'][number]['words'][number];
interface WordIndex { words: TranscriptWord[]; prefixMaxEnd: Rational[] }
/** 単語の配列（正規形の写し）→ 索引。配列が同じオブジェクトなら中身も同じ（写しは不変）。 */
const wordIndexes = new WeakMap<readonly TranscriptWord[], WordIndex>();
/** 音声クリップ（正規形の写し）→ その発話区間。区間は単語配列と fps にも依存するので、両方が同じ時だけ使う。区間のオブジェクトは後で複製してから結合する（書き換えない）。 */
const speechRegionsByClip = new WeakMap<SequenceClip, { words: readonly TranscriptWord[]; fps: Rational; regions: readonly SpeechRegion[] }>();
/** 開始で整列し、各位置までの終了の最大を持つ。単語は保存時に並び順が検証されていないので、ここで整列する。 */
function buildWordIndex(words: readonly TranscriptWord[]): WordIndex {
  const sorted = [...words].sort((a, b) => compareTime(a.start, b.start)), prefixMaxEnd: Rational[] = [];
  let max: Rational | undefined;
  for (const word of sorted) { max = max === undefined || compareTime(word.end, max) > 0 ? word.end : max; prefixMaxEnd.push(max); }
  return { words: sorted, prefixMaxEnd };
}
/** [from, to) に重なり得る単語（開始 < to かつ 終了 > from）。整列済みの開始と単調な累積最大で二分探索し、区間の単語だけ返す。 */
function wordsOverlapping(index: WordIndex, from: Rational, to: Rational): TranscriptWord[] {
  const { words, prefixMaxEnd } = index;
  let lo = 0, hi = words.length;
  // hi: 開始 >= to になる最初の位置
  { let a = 0, b = words.length; while (a < b) { const m = (a + b) >> 1; if (compareTime(words[m]!.start, to) < 0) a = m + 1; else b = m; } hi = a; }
  // lo: 累積最大の終了 > from になる最初の位置（それより前の単語は全部 from 以前に終わっている）
  { let a = 0, b = hi; while (a < b) { const m = (a + b) >> 1; if (compareTime(prefixMaxEnd[m]!, from) <= 0) a = m + 1; else b = m; } lo = a; }
  const result: TranscriptWord[] = [];
  for (let i = lo; i < hi; i++) { const word = words[i]!; if (compareTime(word.end, from) > 0) result.push(word); }
  return result;
}
/** 直前に ScenePlan が検証した（editNotes を外した）文書。次の計画の差分検証の基準にする（別案件の文書なら参照が一致せず、省かれない）。 */
let lastPlanned: SequenceDocument | undefined;
/** 直前に計画した元の文書（editNotes を外す前）。同じオブジェクトの再計画を見分ける。 */
let lastPlannedSource: SequenceDocument | undefined;
const shared=new WeakMap<SequenceDocument,ScenePlan>();
/** 同じ文書オブジェクト（中身を変えないかたまり）につき1回だけ作り、タイムラインとプレビューで共有する。鍵は文書のオブジェクトそのもの（id・版ではない）。
 * 中身の違う一時表示（試し・設定欄の見た目・無音カットの案）は別のオブジェクトなので取り違えない（設計 §2-5）。 */
export function scenePlanFor(document:SequenceDocument):ScenePlan{
  let plan=shared.get(document);if(!plan){plan=new ScenePlan(document);shared.set(document,plan);}return plan;
}
function freeze<T>(value: T): T {
  // 凍結済みの部分木（前の計画が凍結した共有の写し）は下りない（実案件の transcripts 1.3 MB を毎回歩かない。第4弾）。
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) freeze(child); }
  return value;
}
