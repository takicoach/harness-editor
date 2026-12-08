import type {NativeCommand} from '../api';
import type {SequenceCommand} from '../../../core/sequence/commands';
import type {ClipVisual, SequenceClip, SequenceDocument} from '../../../core/sequence/model';
import {planTransition, transitionJoinsForUi, transitionJoinKey, type OverlapTransitionKind} from '../../../core/sequence/transitions';
import {timeNumber} from '../../../core/sequence/time';
import {MAX_SEQUENCE_COMMAND_LEAVES} from '../../../core/sequence/commandTypes';
import {defaultColorGrade} from '../../../core/colorGrade';
import {DEFAULT_MAIN_LAYOUT} from '../../../core/mainLayout';
import {setStillColorGrade,stillColorGrade} from '../../../core/sequence/renderExtras';
import {supportsAnimation, textAnimationSupport, UNSUPPORTED_ANIMATION_REASON} from '../telopAnimationSupport';
import {BLUR_AMOUNT, COLOR_STEP, IN_OUT_FRAMES, TRANSITION_FRAMES, type EffectEntry, type TransitionChoice} from './effectCatalog';
import type {TrackLocks} from './trackLock';
import {compoundMembers} from './editGroups';

/** 適用できるなら送る命令、できないなら無効の理由（そのまま画面に出す）。 */
export type EffectPlan = {ok: true; command: NativeCommand} | {ok: false; reason: string};
const no = (reason: string): EffectPlan => ({ok: false, reason});

const NEED_CLIP = 'クリップを選ぶと適用できます。';
const LOCKED = 'ロック中の段のクリップには適用できません。鍵を外してください。';
const NO_HANDLES = 'このつなぎ目は、転換に使える元素材が足りないため重ねられません。片側のクリップを短くしてください。';
const TOO_SHORT = 'このつなぎ目は、両側のクリップが短いため重ねられません。クリップを長くするか、転換を短くしてください。';
const SPEED_REGISTERED = '速度を設定した案件では転換を付けられません。先に速度を全体へ戻してください。';
const NO_JOIN = '選んだクリップの終わりに、すき間なく続く映像のつなぎ目がありません。';
const SINGLE_FOR_TRANSITION = '切り替えは、クリップを 1 つだけ選んで付けます。';

const KIND_LABEL: Record<SequenceClip['content']['kind'], string> = {
  video: '映像', audio: '音', image: '画像', telop: '字幕', title: 'タイトル', shape: '図形', 'scene-fade': '場面フェード',
};
const visualKinds = new Set<SequenceClip['content']['kind']>(['video', 'image', 'telop', 'title', 'shape']);

const updateClip = (clip: SequenceClip): SequenceCommand => ({type: 'update-clip', clipId: clip.id, patch: {name: clip.name, content: clip.content, visual: clip.visual}});
const withVisual = (clip: SequenceClip): ClipVisual => clip.visual ??= {layout: structuredClone(DEFAULT_MAIN_LAYOUT), opacity: 1, keyframes: []};

/** 1 クリップぶんの書き換え（効果が付けられない時は理由）。 */
function editClip(document: SequenceDocument, source: SequenceClip, entry: EffectEntry): {clip: SequenceClip} | {reason: string;unsupportedKind?:true} {
  const clip = structuredClone(source), content = clip.content, action = entry.action, kind = content.kind;
  const only = (names: string) => ({reason: `「${entry.label}」は${names}のクリップに付けます。選んだのは${KIND_LABEL[kind]}です。`,unsupportedKind:true as const});
  switch (action.kind) {
    case 'color': {
      if (kind!=='image' && kind!=='video') return only('映像と画像');
      const visual=withVisual(clip), before=(kind==='image'?stillColorGrade(visual):visual.colorGrade)??defaultColorGrade();
      const grade={...before,[action.field]:Math.min(100,before[action.field]+COLOR_STEP)};
      if (kind==='image') setStillColorGrade(visual,grade);
      else visual.colorGrade=grade;
      return {clip};
    }
    case 'blur': { if (kind !== 'image') return only('画像'); const visual = withVisual(clip); visual.look = {...visual.look, blur: BLUR_AMOUNT}; return {clip}; }
    case 'flip-x': { if (kind !== 'image') return only('画像'); const visual = withVisual(clip); visual.look = {...visual.look, flipX: true}; return {clip}; }
    case 'motion': {
      if (!visualKinds.has(kind)) return only('映像・画像・字幕・タイトル・図形');
      if (clip.visual?.propertyKeyframes || (kind !== 'telop' && clip.visual?.keyframes.length)) return {reason: 'キーフレームがあるクリップには動きを付けられません。先にキーフレームを外してください。'};
      if (content.kind === 'telop') content.data.motion = {preset: action.preset}; else withVisual(clip).motion = {preset: action.preset};
      return {clip};
    }
    case 'enter': case 'exit': {
      if (!visualKinds.has(kind)) return only('映像・画像・字幕・タイトル・図形');
      withVisual(clip)[action.kind] = {kind: action.anim, frames: IN_OUT_FRAMES}; return {clip};
    }
    case 'text-animation': {
      if (content.kind !== 'telop') return only('字幕');
      if (!supportsAnimation(textAnimationSupport(document, content), action.id)) return {reason: `${UNSUPPORTED_ANIMATION_REASON}別のスタイルを選ぶと使えます。`};
      content.data.animation = action.id; return {clip};
    }
    case 'audio-fade': {
      if (content.kind !== 'audio') return only('音');
      const fps = Math.max(1, Math.round(timeNumber(document.fps)));
      const other = action.edge === 'in' ? content.settings.fadeOutFrames : content.settings.fadeInFrames;
      const room = clip.durationFrames - other;
      if (room < 1) return {reason: '反対側のフェードがクリップ全体を使っているため、もう片方は付けられません。'};
      const frames = Math.min(fps, room);
      if (action.edge === 'in') content.settings.fadeInFrames = frames; else content.settings.fadeOutFrames = frames;
      return {clip};
    }
    case 'transition': return {reason: SINGLE_FOR_TRANSITION};
  }
}

const OVERLAP: Record<Exclude<TransitionChoice, 'fadeBlack' | 'fadeWhite'>, OverlapTransitionKind> = {
  crossfade: 'crossfade', slideLeft: 'slideLeft', slideRight: 'slideRight', slideUp: 'slideUp', slideDown: 'slideDown',
  wipeLeft: 'wipeLeft', wipeRight: 'wipeRight', wipeUp: 'wipeUp', wipeDown: 'wipeDown',
};

/** 選んだクリップの終わり側のつなぎ目へ付ける。NativeTransitionSettings と同じ命令の組み立て。 */
function planTransitionEntry(document: SequenceDocument, clip: SequenceClip, choice: TransitionChoice): EffectPlan {
  if (clip.content.kind !== 'video') return no(`切り替えは映像のクリップに付けます。選んだのは${KIND_LABEL[clip.content.kind]}です。`);
  const join = transitionJoinsForUi(document).find(item => item.outClipId === clip.id);
  if (!join) return no(NO_JOIN);
  const incoming = document.clips.find(item => item.id === join.inClipId);
  const key = transitionJoinKey(join.trackId, join.outClipId, join.inClipId);
  if (key !== join.joinKey) return no(NO_JOIN);
  const overlap = document.transitions.find(item => item.joinKey === join.joinKey && item.inClipId !== undefined);
  if (choice === 'fadeBlack' || choice === 'fadeWhite') {
    const target = {kind: 'join' as const, trackId: join.trackId, outClipId: join.outClipId, inClipId: join.inClipId};
    const fade: SequenceCommand = {type: 'set-scene-fades', targets: [target], change: {enabled: true, durationFrames: TRANSITION_FRAMES, color: choice === 'fadeBlack' ? '#000000' : '#FFFFFF'}};
    return {ok: true, command: overlap ? {type: 'batch', commands: [{type: 'set-transition', joinKey: join.joinKey, transition: null}, fade]} : fade};
  }
  if (clip.speed !== undefined || incoming?.speed !== undefined) return no(SPEED_REGISTERED);
  let planned;
  try { planned = planTransition(document, join.joinKey, OVERLAP[choice], TRANSITION_FRAMES); } catch { return no(NO_JOIN); }
  if ('error' in planned) return no(planned.error === 'NO_HANDLES' ? NO_HANDLES : TOO_SHORT);
  return {ok: true, command: {type: 'set-transition', joinKey: join.joinKey, transition: planned.transition}};
}

/**
 * 選んだクリップへ効果を付ける命令を組む。新しい命令の種類は使わず、調整パネルと同じ update-clip、
 * 切り替えは set-transition / set-scene-fades だけ。複数選択は全部が付けられる時だけ 1 つの batch（取り消し 1 回）にする。
 */
export function planEffect(document: SequenceDocument, selected: readonly string[], entry: EffectEntry, locks: TrackLocks): EffectPlan {
  const selection = selected.map(id => document.clips.find(clip => clip.id === id)).filter((clip): clip is SequenceClip => clip !== undefined);
  const compound = compoundMembers(document,selection);
  const clips = compound.length ? compound : selection;
  if (!clips.length) return no(NEED_CLIP);
  if (clips.some(clip => locks.has(clip.trackId))) return no(LOCKED);
  if (clips.some(clip => clip.content.kind === 'scene-fade')) return no('場面フェードのクリップには効果を付けられません。');
  if (entry.action.kind === 'transition') {
    if (clips.length !== 1) return no(SINGLE_FOR_TRANSITION);
    return planTransitionEntry(document, clips[0]!, entry.action.choice);
  }
  if (clips.length > MAX_SEQUENCE_COMMAND_LEAVES) return no(`一度に付けられるのは ${MAX_SEQUENCE_COMMAND_LEAVES} クリップまでです。`);
  const commands: SequenceCommand[] = [];
  for (const clip of clips) {
    const edited = editClip(document, clip, entry);
    if ('reason' in edited) {
      if (compound.length && edited.unsupportedKind) continue;
      const linkedKind = clip.content.kind==='audio'?'video':clip.content.kind==='video'?'audio':null;
      const linkedSelection = linkedKind && clip.linkGroupId && clips.some(other =>
        other.content.kind===linkedKind && other.linkGroupId===clip.linkGroupId);
      return no(linkedSelection
        ? `${edited.reason}「映像と音声をまとめて選ぶ」を切り、選択を解除してから対象を選び直してください。`
        : edited.reason);
    }
    commands.push(updateClip(edited.clip));
  }
  if (!commands.length) return no('まとめの中にこの効果を付けられるクリップがありません。');
  return {ok: true, command: commands.length === 1 ? commands[0]! : {type: 'batch', commands}};
}
