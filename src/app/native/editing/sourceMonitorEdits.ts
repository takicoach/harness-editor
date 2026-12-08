import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceAsset, type SequenceClip, type SequenceDocument, type SequenceTrack } from '../../../core/sequence/model';
import { divideTime, multiplyTime, rational, subtractTime, timeNumber, type Rational } from '../../../core/sequence/time';
import { nativeSpeedRate } from '../../../core/sequence/speedCommandValidation';
import { buildMediaPlacement } from '../library/placement';
import { pushOpenTracksForInsert } from './openTracksForInsert';
import { markedRange, type InOutMarks } from './inOut';
import { ungroupAfterOverwrite } from './editGroups';

export type SourceMonitorEdit = 'insert' | 'overwrite' | 'fit-insert' | 'fit-overwrite';
export type SourceMediaPart = 'all' | 'video' | 'audio';
export interface SourceMonitorRange { inSeconds: Rational; outSeconds: Rational; marked?:boolean; part?:SourceMediaPart }
export type SourceDestinations=Partial<Record<SequenceTrack['kind'],string>>;
export interface SourceRouting {destinations:SourceDestinations;noFollow:ReadonlySet<string>}

const fitsProgram=(mode:SourceMonitorEdit)=>mode==='fit-insert'||mode==='fit-overwrite';

function sourceDuration(range:SourceMonitorRange,doc:SequenceDocument):number{
  return Math.round(timeNumber(multiplyTime(subtractTime(range.outSeconds,range.inSeconds),doc.fps)));
}

export function sourcePlacementFrame(doc:SequenceDocument,playhead:number,source:SourceMonitorRange,marks:InOutMarks,
  mode:SourceMonitorEdit='overwrite'):{at:number;notice?:string;fitFrames?:number}{
  const program=markedRange(marks,doc.sequenceEndFrame);
  if(fitsProgram(mode)){
    if(!source.marked||!program||marks.inFrame===null||marks.outFrame===null)
      throw new Error('素材とプログラムの両方に開始点と終了点を設定してください。');
    return {at:program.startFrame,fitFrames:program.endFrame-program.startFrame};
  }
  if(!source.marked)return {at:playhead};
  const duration=sourceDuration(source,doc);
  const at=marks.inFrame??(marks.outFrame===null?playhead:marks.outFrame+1-duration);
  return marks.inFrame!==null&&marks.outFrame!==null&&program&&program.endFrame-program.startFrame!==duration
    ?{at,notice:'素材とプログラムの範囲の長さが合わないため、プログラムの開始点と素材の範囲で配置しました。'}
    :{at};
}

export function buildSourceMonitorEdit(
  doc: SequenceDocument,
  asset: SequenceAsset,
  mode: SourceMonitorEdit,
  {at, inSeconds, outSeconds, fitFrames, part='all'}: SourceMonitorRange & {at: number;fitFrames?:number},
  targets: ReadonlySet<string>,
  locked: ReadonlySet<string>,
  newId: () => string,
  routing?:SourceRouting,
): { command: Extract<SequenceCommand, { type: 'batch' }>; selectId: string } {
  const sourceFrames = sourceDuration({inSeconds,outSeconds},doc);
  const fitted=fitsProgram(mode);
  const duration = fitted?fitFrames??0:sourceFrames;
  if (!Number.isSafeInteger(at) || at < 0 || at > doc.sequenceEndFrame || !Number.isSafeInteger(duration) || duration < 1) {
    throw new Error('素材と挿入先の範囲を確認してください');
  }
  const rate=fitted
    ?nativeSpeedRate(divideTime(multiplyTime(subtractTime(outSeconds,inSeconds),doc.fps),rational(duration)))
    :rational(1);
  const eligible = (track:SequenceTrack,kind:SequenceTrack['kind'])=>track.kind===kind
    && !doc.clips.some(clip => clip.trackId === track.id && clip.content.kind === 'scene-fade');
  const target = (kind: SequenceTrack['kind']) => {
    const explicit=routing?.destinations[kind];
    if(explicit!==undefined){
      const track=doc.tracks.find(item=>item.id===explicit);
      if(!track||!eligible(track,kind))throw new Error('素材の指定先を選び直してください。');
      if(locked.has(explicit))throw new Error(`${track.name}がロック中です。ロックを外すか素材の指定先を変えてください。`);
      return track;
    }
    return doc.tracks.find(track=>eligible(track,kind)&&targets.has(track.id)&&!locked.has(track.id));
  };
  const video = asset.streams.some(stream => stream.kind === 'video');
  const audio = asset.streams.some(stream => stream.kind === 'audio');
  if (part==='video'&&!video) throw new Error('この素材に映像はありません。');
  if (part==='audio'&&!audio) throw new Error('この素材に音声はありません。');
  const targetKind = video && part !== 'audio' ? 'visual' : 'audio';
  const placement = buildMediaPlacement({...doc,clips:doc.clips.filter(clip => clip.content.kind === 'scene-fade')},
    asset, at, target(targetKind)?.id, {locked,loop:false,targetKind}, newId);
  if ('error' in placement) throw new Error(placement.error);
  const audioTrack = audio&&part!=='video'&&targetKind!=='audio'?target('audio'):undefined;
  const clips = placement.commands.flatMap(operation => operation.type === 'insert' ? operation.clips : [])
    .filter(clip=>part==='all'||clip.content.kind===part).map((clip): SequenceClip => {
    if (clip.content.kind !== 'video' && clip.content.kind !== 'audio') throw new Error('映像または音声の範囲を選んでください');
    const {linkGroupId,...clipWithoutLink}=clip;
    return {...clipWithoutLink, ...(part==='all'&&linkGroupId!==undefined?{linkGroupId}:{}), trackId:clip.content.kind === 'audio' && audioTrack ? audioTrack.id : clip.trackId,
      durationFrames:duration,
      // The effect clock keeps the source extent, as it does when the speed dialog retimes an ordinary placement.
      clock:{...clip.clock,rate:multiplyTime(clip.clock.rate,divideTime(rate,clip.content.rate)),duration:rational(Math.max(1,sourceFrames))},
      content:{...clip.content,sourceIn:inSeconds,rate}};
  });
  const destination = new Set(clips.map(clip => clip.trackId));
  const commands: SequenceCommand[] = [];
  let current = doc;
  const run = (operation: SequenceCommand) => {
    current = applySequenceCommand(current, operation);
    commands.push(operation);
  };
  for (const operation of placement.commands) {
    if (operation.type === 'add-track' && destination.has(operation.track.id)) run(operation);
  }
  if (mode === 'insert' || mode === 'fit-insert') {
    // Direct destinations still need room; follow controls only the other tracks.
    const stationary=routing?.noFollow.size?new Set([...routing.noFollow].filter(id=>!destination.has(id))):undefined;
    const pushed = pushOpenTracksForInsert(current, at, duration, locked, stationary);
    current = pushed.document;
    commands.push(...pushed.commands);
  } else {
    const split = (frame: number) => {
      const clipIds = current.clips.filter(clip => destination.has(clip.trackId) && clip.startFrame < frame && frame < clipEnd(clip)).map(clip => clip.id);
      if (clipIds.length) run({type:'split',frame,clipIds,linked:false});
    };
    split(at);
    split(at + duration);
    const clipIds = current.clips.filter(clip => destination.has(clip.trackId) && clip.startFrame >= at && clipEnd(clip) <= at + duration).map(clip => clip.id);
    if (clipIds.length) {
      const groups=ungroupAfterOverwrite(current,clipIds,locked);
      run({type:'delete',clipIds,linked:false});
      groups.forEach(run);
    }
  }
  run({type:'insert',clips});
  return {command:{type:'batch',commands},selectId:clips[0]!.id};
}
