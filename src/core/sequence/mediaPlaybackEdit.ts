import { SequenceError } from './errors';
import { isReverseMedia } from './mediaSourceTime';
import { clipEnd, isMediaContent, type SequenceClip, type SequenceDocument } from './model';
import { nativeSpeedRate } from './speedCommandValidation';
import { addTime, compareTime, divideTime, floorTime, multiplyTime, rational, type Rational } from './time';

export type SetMediaRamp = { type:'set-media-ramp'; clipId:string; rates:{start:Rational;end:Rational;firstFrame?:number;lastFrame?:number}|null };
export type SetMediaDirection = { type: 'set-media-direction'; clipId: string; reverse: boolean; rate?: Rational };

export function mediaPlaybackPeers(doc: SequenceDocument, clip: SequenceClip): SequenceClip[] {
  return clip.linkGroupId ? doc.clips.filter(item => item.linkGroupId === clip.linkGroupId) : [clip];
}

/** `changesLength`: the edit also changes the clip length (a new rate), which a transition overlap cannot follow. A pure direction flip keeps the length. */
export function mediaDirectionIssue(doc: SequenceDocument, clips: readonly SequenceClip[], changesLength = false): string | undefined {
  const ids = new Set(clips.map(clip => clip.id));
  const lineage = new Set(clips.flatMap(clip => clip.continuationGroupId ?? []));
  if (clips.some(clip => !isMediaContent(clip.content) || clip.speed || clip.insertOwnSpeed || clip.legacyAudioContinuity || clip.legacyMainRole
    || (clip.content.kind === 'audio' && clip.content.loop))) return '速度基準やループを持つクリップは逆再生できません';
  if (doc.clips.some(item => item.anchor?.kind === 'source' && ids.has(item.anchor.clipOccurrenceId)))
    return '素材に結び付いた字幕があるクリップは逆再生できません';
  if (changesLength && doc.transitions.some(item => ids.has(item.outClipId) || !!item.inClipId && ids.has(item.inClipId)))
    return '転換があるクリップは速度を変えられません';
  if (doc.cutArchive?.entries.some(entry =>
    [entry.boundary, ...(entry.trackBoundaries ?? []).map(track => track.boundary)].some(boundary => boundary.references.some(ref => ids.has(ref.clipId)))
    || entry.clips.some(clip => !!clip.continuationGroupId && lineage.has(clip.continuationGroupId))))
    return 'カットの復元記録に結び付いたクリップは逆再生できません';
  return undefined;
}

export function mediaPlaybackDuration(clip: SequenceClip, rate: Rational): number {
  if (!isMediaContent(clip.content)) throw new Error('映像か音声が必要です');
  return floorTime(divideTime(multiplyTime(rational(clip.durationFrames), clip.content.rate), rate));
}

export function setMediaPlayback(doc: SequenceDocument, command: SetMediaDirection): SequenceDocument {
  const target = doc.clips.find(clip => clip.id === command.clipId);
  if (!target) throw new SequenceError('MISSING_TARGET', '対象のクリップが見つかりません', [command.clipId]);
  if (typeof command.reverse !== 'boolean') throw new SequenceError('INVALID_DOCUMENT', '再生方向の指定が不正です');
  const peers = mediaPlaybackPeers(doc, target), ids = new Set(peers.map(clip => clip.id));
  if (peers.every(clip => isReverseMedia(clip) === command.reverse) && command.rate === undefined) return doc;
  const reason = mediaDirectionIssue(doc, peers, command.rate !== undefined);
  if (reason) throw new SequenceError('INVALID_RANGE', reason, [...ids]);
  const rate = command.rate === undefined ? undefined : nativeSpeedRate(command.rate);
  const clips = doc.clips.map(clip => {
    if (!ids.has(clip.id) || !isMediaContent(clip.content)) return clip;
    const {direction: _old, ...content} = clip.content;
    const next = {...clip, content:{...content, ...(command.reverse ? {direction:'reverse' as const} : {})}};
    if (rate === undefined || compareTime(content.rate, rate) === 0) return next;
    if ('rateRamp' in content && content.rateRamp) throw new SequenceError('INVALID_RANGE', '先に途中の速度変更を解除してください', [clip.id]);
    const durationFrames = mediaPlaybackDuration(clip, rate), factor = divideTime(rate, content.rate);
    if (durationFrames < 1) throw new SequenceError('INVALID_RANGE', 'この速度ではクリップが1コマ未満になります', [clip.id]);
    return {...next, durationFrames, content:{...next.content, rate},
      clock:{...clip.clock,rate:multiplyTime(clip.clock.rate,factor)},
      ...(clip.visual?.keyframeClock && {visual:{...clip.visual,keyframeClock:{
        ...clip.visual.keyframeClock,rate:multiplyTime(clip.visual.keyframeClock.rate,factor),
      }}})};
  });
  return {...doc, clips, sequenceEndFrame:clips.reduce((end,clip)=>Math.max(end,ids.has(clip.id)?clipEnd(clip):0),doc.sequenceEndFrame)};
}

export function setMediaRamp(doc:SequenceDocument, command:SetMediaRamp):SequenceDocument {
  const target=doc.clips.find(clip=>clip.id===command.clipId);
  if(!target)throw new SequenceError('MISSING_TARGET','対象のクリップが見つかりません',[command.clipId]);
  const peers=mediaPlaybackPeers(doc,target),ids=new Set(peers.map(clip=>clip.id));
  if(!command.rates&&peers.every(clip=>!isMediaContent(clip.content)||!clip.content.rateRamp))return doc;
  const reason=mediaDirectionIssue(doc,peers,true);
  if(reason)throw new SequenceError('INVALID_RANGE',reason.replaceAll('逆再生','途中の速度変更'),[...ids]);
  const rates=command.rates===null?null:{...command.rates,start:nativeSpeedRate(command.rates.start),end:nativeSpeedRate(command.rates.end)};
  return {...doc,clips:doc.clips.map(clip=>{
    if(!ids.has(clip.id)||!isMediaContent(clip.content))return clip;
    const {rateRamp:_old,...content}=clip.content;
    if(!rates)return {...clip,content};
    const first=rates.firstFrame??0,last=rates.lastFrame??clip.durationFrames,lengthFrames=last-first;
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||last>clip.durationFrames||lengthFrames<1)
      throw new SequenceError('INVALID_RANGE','速度の2点を選択したクリップの範囲内に置いてください',[clip.id]);
    const smoothAverage=divideTime(addTime(rates.start,rates.end),rational(2));
    const sourceFrames=addTime(multiplyTime(rates.start,rational(first)),addTime(multiplyTime(smoothAverage,rational(lengthFrames)),
      multiplyTime(rates.end,rational(clip.durationFrames-last))));
    const average=divideTime(sourceFrames,rational(clip.durationFrames));
    const reverse=isReverseMedia(clip);
    const {start,end}=reverse?{start:rates.end,end:rates.start}:rates;
    const offsetFrames=reverse?last-clip.durationFrames:0-first;
    return {...clip,content:{...content,rate:average,rateRamp:{start,end,lengthFrames,offsetFrames}}};
  })};
}
