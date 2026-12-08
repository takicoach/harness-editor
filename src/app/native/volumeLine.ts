// src/app/native/volumeLine.ts
import { MAIN_AUDIO_GAIN_DB_MAX, MAIN_AUDIO_GAIN_DB_MIN } from '../../core/mainAudio';
import { MAX_CLIP_ATTRIBUTE_TARGETS } from '../../core/sequence/commandTypes';
import type { SequenceCommand } from '../../core/sequence/commands';
import type { SequenceClip, VolumePoint } from '../../core/sequence/model';
import {MAX_VOLUME_POINTS,volumeMultiplier,volumeClockAt} from '../../core/sequence/audioVolumeCurve';

/**
 * 音量の線の高さを決める。
 * dB を実測した点から範囲内の割合 t に換算し、点の間は直線で補う。
 * （設計 §13-10 の「dB に対して直線」から変えた。計画の「設計との違い」）。音量は今の範囲 −60〜+12 dB の端で止める。
 */
/** 実測の表: [dB, t]。t は範囲の上端 0〜下端 1。+15 と −∞ は表の端で、音量はそこまで届かない（−60〜+12 で止める）。 */
export const VOLUME_FADER_POINTS: readonly (readonly [db: number, t: number])[] = [
  [15, 0], [12, 0.057], [9, 0.114], [6, 0.181], [3, 0.267], [0, 0.352], [-3, 0.448], [-6, 0.533], [-9, 0.6],
  [-12, 0.657], [-18, 0.752], [-24, 0.819], [-30, 0.867], [-40, 0.924], [-48, 0.952], [-60, 0.981], [-Infinity, 1],
];
/** 範囲の上端（段の上から）: クリップの top 1＋縁 1＋名前の帯 17（native-track-timeline.css の名前: 行の高さ 16＋上の余白 1）。 */
export const VOLUME_AREA_TOP = 19;
/** 範囲の下端（段の下から）: 段とクリップの下の隙間 1＋クリップの下端から 9（実測）。 */
export const VOLUME_AREA_BOTTOM = 10;
/** 線の太さ（実測。CSS の `.native-ptl-volume>i` の高さと同じ）。 */
export const VOLUME_LINE_THICKNESS = 2;
/** 線の上下でつかめる幅（§13-10「線の上下 3 の範囲」）。 */
export const VOLUME_LINE_GRAB = 3;
/** 縦にこれだけ動くまでは押しただけ（実測の遊び）。 */
export const VOLUME_DRAG_SLOP = 3;
/** 追加の編集配置系のクリップの中身の上端は、段の上端から 2（クリップの top 1＋縁 1。native-track-timeline.css のクリップの規則）。 */
export const PTL_CLIP_INSET = 2;

const clampDb = (db: number) => Math.min(MAIN_AUDIO_GAIN_DB_MAX, Math.max(MAIN_AUDIO_GAIN_DB_MIN, db));

/** dB → t（表の点の間は直線）。+15 以上は 0、−∞ は 1。−60 より下の有限の値は −60 と同じ t（−∞ との間は直線で結べない）。 */
export function volumeT(db: number): number {
  if (Number.isNaN(db)) return Number.NaN;
  const points = VOLUME_FADER_POINTS;
  if (db >= points[0]![0]) return 0;
  if (db === -Infinity) return 1;
  for (let i = 1; i < points.length; i++) {
    const [a, ta] = points[i - 1]!, [b, tb] = points[i]!;
    if (db >= b) return b === -Infinity ? ta : ta + (a - db) / (a - b) * (tb - ta);
  }
  return 1;
}

/** t → dB（volumeT の逆）。0 以下は +15、−60 の t（0.981）より大きければ −∞。 */
export function volumeDbAtT(t: number): number {
  if (Number.isNaN(t)) return Number.NaN;
  const points = VOLUME_FADER_POINTS;
  if (t <= 0) return points[0]![0];
  for (let i = 1; i < points.length; i++) {
    const [a, ta] = points[i - 1]!, [b, tb] = points[i]!;
    if (t <= tb) return b === -Infinity ? -Infinity : a + (t - ta) / (tb - ta) * (b - a);
  }
  return -Infinity;
}

/** 線の範囲の高さ（段の高さ − 29）。段がとても低くても 1（0 で割らない）。 */
export function volumeAreaHeight(rowHeight: number): number {
  return Math.max(1, rowHeight - VOLUME_AREA_TOP - VOLUME_AREA_BOTTOM);
}

/** 段の上端から線（太さ 2）の上端までの px = round(19 + 範囲の高さ × t)。音量は −60〜+12 に収めてから換算する。NaN は null（線を出さない）。 */
export function volumeLineTop(gainDb: number, rowHeight: number): number | null {
  if (Number.isNaN(gainDb)) return null;
  return Math.round(VOLUME_AREA_TOP + volumeAreaHeight(rowHeight) * volumeT(clampDb(gainDb)));
}

/** クリップの中身の上端から線までの px（volumeLineTop − PTL_CLIP_INSET）。NaN は undefined（線を出さない）。 */
export function volumeTopInClip(gainDb: number, rowHeight: number): number | undefined {
  const top = volumeLineTop(gainDb, rowHeight);
  return top === null ? undefined : top - PTL_CLIP_INSET;
}

/**
 * 線を縦に dy px 引いた後の音量。掴んだ時の線の位置から dy だけ線を動かし（1:1）、その位置の t を表で dB に戻す
 * （1px あたりの dB は位置と段の高さで変わる）。0.1 dB に丸め、−60〜+12 に収める。動かさなければ元の値のまま（丸めない）。
 * 遊び（VOLUME_DRAG_SLOP）は呼ぶ側（NativeTimeline の move）で見る。
 */
export function volumeAfterDrag(fromDb: number, dy: number, rowHeight: number): number {
  if (dy === 0) return fromDb;
  const height = volumeAreaHeight(rowHeight);
  return clampDb(Math.round(volumeDbAtT((height * volumeT(clampDb(fromDb)) + dy) / height) * 10) / 10);
}

/** 引いている間の札の文字（実測: 小数 1 桁。+ は付けない。5.1 dB／0.0 dB／-22.9 dB）。−∞ は「-∞ dB」、NaN は空文字。 */
export function formatVolumeDb(db: number): string {
  if (Number.isNaN(db)) return '';
  if (db === -Infinity) return '-∞ dB';
  if (db === Infinity) return '∞ dB';
  return `${(Math.round(db * 10) / 10).toFixed(1)} dB`;
}

/**
 * 音量を変える命令。インスペクターの「音量（dB）」と同じ update-clip（設計 §7「今の音量の命令をそのまま使う」）で、
 * content の音量だけを替える。同じ値・NaN・音声でないクリップは null（命令を出さない）。
 */
export function volumeCommand(clip: SequenceClip, gainDb: number): Extract<SequenceCommand, { type: 'update-clip' }> | null {
  const content = clip.content;
  if (content.kind !== 'audio' || Number.isNaN(gainDb) || content.settings.gainDb === gainDb) return null;
  return { type: 'update-clip', clipId: clip.id, patch: { content: { ...content, settings: { ...content.settings, gainDb } } } };
}

export function planClipGain(clips:readonly SequenceClip[], value:number, relative:boolean, locked:ReadonlySet<string>):SequenceCommand|null {
  const updates=clips.flatMap(clip=>{
    if(clip.content.kind!=='audio')return [];
    if(locked.has(clip.trackId))throw new Error('音声トラックのロックを外してください。');
    const previous=clip.content.settings.gainDb,gainDb=clampDb(value+(relative?previous:0));
    return Number.isFinite(gainDb)&&gainDb!==previous?[{clipId:clip.id,gainDb}]:[];
  });
  if(updates.length>MAX_CLIP_ATTRIBUTE_TARGETS)throw new Error('一度に変更する音声クリップを減らしてください。');
  return updates.length?{type:'update-clip-attributes',intent:'gain',updates}:null;
}

export function pointVolumeDb(clip:SequenceClip,at:number):number {
  if(clip.content.kind!=='audio')return 0;
  return clip.content.settings.gainDb+20*Math.log10(volumeMultiplier(clip.content.volumeCurve,at));
}

export function volumePointAtFrame(clip:SequenceClip,frame:number,db:number,from?:number|null):VolumePoint {
  const audio=clip.content.kind==='audio'?clip.content:null;
  const base=audio?.settings.gainDb??0,interpolation=audio?.volumeCurve?.find(point=>point.at===from)?.interpolation;
  return {at:volumeClockAt(clip,frame),level:10**((db-base)/20),...(interpolation?{interpolation}:{})};
}

export function changeVolumeCurve(points:readonly VolumePoint[],removeAt:number|null,point?:VolumePoint):VolumePoint[]{
  const next=points.filter(item=>item.at!==removeAt&&item.at!==point?.at);
  return point?[...next,point].sort((a,b)=>a.at-b.at):next;
}

export function volumePointCommand(clip:SequenceClip,removeAt:number|null,point?:VolumePoint):Extract<SequenceCommand,{type:'update-clip'}>|null {
  if(clip.content.kind!=='audio')return null;
  const {volumeCurve=[],...content}=clip.content;
  const curve=changeVolumeCurve(volumeCurve,removeAt,point);
  if(curve.length>MAX_VOLUME_POINTS||JSON.stringify(curve)===JSON.stringify(volumeCurve))return null;
  return {type:'update-clip',clipId:clip.id,patch:{content:{...content,...(curve.length?{volumeCurve:curve}:{})}}};
}
