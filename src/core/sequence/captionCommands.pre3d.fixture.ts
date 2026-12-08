import { createHash } from 'node:crypto';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { fixture } from './fixtures';
import { DEFAULT_MAIN_LAYOUT } from '../mainLayout';
import type { ClipVisual, SequenceClip, SequenceDocument } from './model';
import { F0 } from './rippleScope.fixture';
import { captionLedgers } from './speedCaptionLedger';
import { rational as r } from './time';

/**
 * 速度の登録が無い字幕の分割・結合（split-caption / merge-captions）を、3d の前（2b080d07）の実装と比べるための入力と結果の指紋。
 * captionCommands.pre3d.test.ts と、3d の前の結果を写す scripts/caption-commands-pre3d-golden.ts が使う。
 * 結果の指紋は、結果の全文を鍵で整列した JSON の sha256。失敗した命令は誤りの code と文言。
 */
export type CaptionApply = (document: SequenceDocument, command: SequenceCommand) => SequenceDocument;
export interface CaptionCase { name: string; document: SequenceDocument; command: SequenceCommand }

const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, (item as Record<string, unknown>)[key]])) : item);
export function captionResultFingerprint(apply: CaptionApply, item: CaptionCase): string {
  try { return createHash('sha256').update(canonical(apply(structuredClone(item.document), item.command))).digest('hex'); }
  catch (cause) { const error = cause as { code?: string; message?: string }; return `error:${error.code ?? ''}:${error.message ?? String(cause)}`; }
}
export const captionCommandTarget = (command: SequenceCommand) => command.type === 'split-caption' ? command.clipId : command.type === 'merge-captions' ? command.firstClipId : '';
export const isRegisteredCaption = (document: SequenceDocument, clipId: string) => captionLedgers(document).some(ledger => ledger.parts.some(part => part.reservedRenderId === clipId));
const split = (clipId: string, frame: number): SequenceCommand => ({ type: 'split-caption', clipId, frame, leftText: `左${frame}`, rightText: `右${frame}` });
const merge = (firstClipId: string, secondClipId: string): SequenceCommand => ({ type: 'merge-captions', firstClipId, secondClipId });
const telop = (id: string, trackId: string, startFrame: number, durationFrames: number, text: string): SequenceClip =>
  ({ id, name: text, trackId, startFrame, durationFrames, clock: { offset: r(0), rate: r(1), duration: r(durationFrames) }, content: { kind: 'telop', data: { text } } });
const newRightPart = (before: SequenceDocument, after: SequenceDocument, trackId: string, frame: number) =>
  after.clips.find(clip => !before.clips.some(old => old.id === clip.id) && clip.trackId === trackId && clip.startFrame === frame)!.id;
const fadeAndMove = (opacity: number): ClipVisual => ({ layout: { ...DEFAULT_MAIN_LAYOUT, position: { x: 0, y: 0.6 } }, opacity,
  keyframes: [{ frame: r(0), value: { opacity: 0 } }, { frame: r(20), value: { opacity: 1 } }, { frame: r(120), value: { position: { x: 0, y: 0.3 }, scale: 1.2 } }] });

/** 入力はどれも今の実装の命令で作る（3d の前と同じ版 2 の文書）。比べるのは最後の 1 命令だけ。 */
export function pre3dCaptionCases(): CaptionCase[] {
  const list: CaptionCase[] = [];
  const add = (name: string, document: SequenceDocument, command: SequenceCommand) => list.push({ name, document: structuredClone(document), command });
  // 元の発話に連動する字幕（30〜270）。端の前後と途中を分割し、分割した 2 片を結合する。
  const base = fixture();
  for (const frame of [29, 30, 31, 32, 60, 90, 120, 149, 150, 151, 180, 210, 240, 268, 269, 270, 271]) add(`発話に連動 分割 ${frame}`, base, split('telop', frame));
  for (const frame of [31, 150, 269]) {
    const parts = applySequenceCommand(base, split('telop', frame));
    add(`発話に連動 分割 ${frame} の後に結合`, parts, merge('telop', newRightPart(base, parts, 'v2', frame)));
  }
  // 連動の無い字幕 2 つ（間が空いている・隣り合う・間に別の字幕・順が逆・同じ字幕）。
  const loose = fixture();
  delete loose.clips.find(clip => clip.id === 'telop')!.anchor;
  loose.clips.push(telop('later', 'v2', 290, 40, '後の字幕'));
  loose.sequenceEndFrame = Math.max(loose.sequenceEndFrame, 330);
  add('連動なし 間を空けて結合', loose, merge('telop', 'later'));
  const touching = structuredClone(loose);
  touching.clips.find(clip => clip.id === 'later')!.startFrame = 270;
  add('連動なし 隣り合う字幕の結合', touching, merge('telop', 'later'));
  for (const frame of [31, 101, 199, 269]) add(`連動なし 分割 ${frame}`, loose, split('telop', frame));
  const between = structuredClone(loose);
  between.clips.push(telop('middle', 'v2', 275, 10, '間'));
  add('連動なし 間の字幕を飛ばす結合', between, merge('telop', 'later'));
  add('連動なし 順が逆の結合', loose, merge('later', 'telop'));
  add('連動なし 同じ字幕の結合', loose, merge('telop', 'telop'));
  // 動きと不透明度のキーフレームを持つ字幕・装飾テロップ・タイトル。
  const animated = structuredClone(loose);
  animated.clips.find(clip => clip.id === 'telop')!.visual = fadeAndMove(0.8);
  animated.clips.find(clip => clip.id === 'later')!.visual = fadeAndMove(0.5);
  for (const frame of [31, 45, 100, 150, 269]) add(`キーフレーム 分割 ${frame}`, animated, split('telop', frame));
  add('キーフレーム 結合', animated, merge('telop', 'later'));
  const manual = structuredClone(loose);
  for (const clip of manual.clips) if (clip.content.kind === 'telop') clip.content = { ...clip.content, data: { ...clip.content.data, manual: true } };
  add('装飾テロップ 結合', manual, merge('telop', 'later'));
  add('装飾テロップ 分割', manual, split('telop', 120));
  const mixed = structuredClone(manual), plain = mixed.clips.find(clip => clip.id === 'later')!;
  if (plain.content.kind === 'telop') plain.content = { ...plain.content, data: { text: '字幕' } };
  add('装飾テロップと字幕の結合（断る）', mixed, merge('telop', 'later'));
  const titles = structuredClone(loose);
  for (const clip of titles.clips) if (clip.content.kind === 'telop') clip.content = { kind: 'title', data: { text: clip.content.data.text }, style: { top: 10, left: 20, fontSize: 32 } } as SequenceClip['content'];
  add('タイトル 結合', titles, merge('telop', 'later'));
  for (const frame of [31, 150, 269]) add(`タイトル 分割 ${frame}`, titles, split('telop', frame));
  // 合成素材の文書（F0）の連動字幕（20〜80）。
  const synthetic = F0();
  for (const frame of [19, 20, 21, 35, 49, 50, 51, 65, 79, 80, 81]) add(`F0 分割 ${frame}`, synthetic, split('t1', frame));
  for (const frame of [21, 50, 79]) {
    const parts = applySequenceCommand(synthetic, split('t1', frame));
    add(`F0 分割 ${frame} の後に結合`, parts, merge('t1', newRightPart(synthetic, parts, 't', frame)));
  }
  // カット記録の境目が字幕の端を指す文書。
  const archived = applySequenceCommand(applySequenceCommand(fixture(), { type: 'ripple-delete', startFrame: 270, endFrame: 280 }), { type: 'ripple-delete', startFrame: 20, endFrame: 30 });
  const archivedTelop = archived.clips.find(clip => clip.id === 'telop')!;
  for (const offset of [1, 100, archivedTelop.durationFrames - 1]) add(`カット記録あり 分割 +${offset}`, archived, split('telop', archivedTelop.startFrame + offset));
  const archivedParts = applySequenceCommand(archived, split('telop', archivedTelop.startFrame + 100));
  add('カット記録あり 分割の後に結合', archivedParts, merge('telop', newRightPart(archived, archivedParts, 'v2', archivedTelop.startFrame + 100)));
  // 速度を登録した文書で、登録の無い（連動の無い）字幕。
  const speedBase = applySequenceCommand(applySequenceCommand(F0(), { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] }), { type: 'upgrade-native-speed' });
  const speedLoose = structuredClone(speedBase);
  speedLoose.tracks.push({ id: 'free', kind: 'visual', name: '装飾', enabled: true });
  speedLoose.clips.push(telop('free-1', 'free', 10, 30, '一つ目'), telop('free-2', 'free', 50, 40, '二つ目'));
  for (const frame of [11, 25, 39]) add(`速度の登録あり 分割 ${frame}`, speedLoose, split('free-1', frame));
  add('速度の登録あり 結合', speedLoose, merge('free-1', 'free-2'));
  const inside = structuredClone(speedLoose);
  inside.clips = inside.clips.map(clip => clip.id === 'free-1' ? { ...clip, startFrame: 5, durationFrames: 10, clock: { ...clip.clock, duration: r(10) } }
    : clip.id === 'free-2' ? { ...clip, startFrame: 20, durationFrames: 20, clock: { ...clip.clock, duration: r(20) } } : clip);
  const doubled = applySequenceCommand(inside, { type: 'set-native-global-speed', rate: r(2) });
  add('2 倍速 終端の内側の字幕の結合', doubled, merge('free-1', 'free-2'));
  for (const clip of doubled.clips.filter(item => item.trackId === 'free')) add(`2 倍速 分割 ${clip.id}`, doubled, split(clip.id, clip.startFrame + Math.floor(clip.durationFrames / 2)));
  return list;
}
