import {SequenceError} from './errors';
import {clipEnd,type SequenceClip,type SequenceDocument} from './model';

export const MAX_CAMERA_ANGLES=4;
export const isCameraAngleNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=MAX_CAMERA_ANGLES;

export function cameraMembersAt(document:SequenceDocument,groupId:string,frame:number):SequenceClip[] {
  return document.clips.filter(clip=>clip.cameraAngle?.groupId===groupId&&clip.startFrame<=frame&&frame<clipEnd(clip))
    .sort((left,right)=>left.cameraAngle!.number-right.cameraAngle!.number);
}

export function alignedCameras(document:SequenceDocument,videoIds:readonly string[]) {
  const tracks=new Set(document.tracks.filter(track=>track.enabled).map(track=>track.id));
  const videos=videoIds.map(id=>document.clips.find(clip=>clip.id===id));
  const first=videos[0];
  if(!first||videos.length<2||videos.length>MAX_CAMERA_ANGLES||
    !videos.every((clip):clip is SequenceClip=>!!clip&&clip.content.kind==='video'&&!clip.cameraAngle&&clip.enabled!==false&&tracks.has(clip.trackId)&&
      clip.startFrame===first.startFrame&&clip.durationFrames===first.durationFrames)||
    new Set(videos.map(clip=>clip.trackId)).size!==videos.length)return null;
  const links=new Set(videos.flatMap(clip=>clip.linkGroupId?[clip.linkGroupId]:[]));
  const audio=document.clips.filter(clip=>clip.content.kind==='audio'&&clip.linkGroupId&&links.has(clip.linkGroupId)
    &&clip.startFrame===first.startFrame&&clipEnd(clip)===clipEnd(first)&&tracks.has(clip.trackId));
  return {videos,audio};
}

export function createCameraGroup(document:SequenceDocument,groupId:string,videoIds:readonly string[],audioId:string|null):SequenceDocument {
  const live=alignedCameras(document,videoIds);
  if(!live||document.clips.some(clip=>clip.cameraAngle?.groupId===groupId))
    throw new SequenceError('INVALID_RANGE','同じ開始位置と長さの映像を、別々のトラックから2〜4本選んでください。');
  if(audioId!==null&&!live.audio.some(clip=>clip.id===audioId))
    throw new SequenceError('MISSING_TARGET','選んだ映像と同じ区間の原音を指定してください。');
  const slots=new Map(live.videos.map((clip,index)=>[clip.id,index+1])), audio=new Set(live.audio.map(clip=>clip.id));
  return {...document,clips:document.clips.map(clip=>{
    const number=slots.get(clip.id);
    if(number!==undefined)return {...clip,cameraAngle:{groupId,number},...(number===1?{}:{enabled:false})};
    if(!audio.has(clip.id))return clip;
    if(clip.id===audioId){const {enabled:_enabled,...rest}=clip;return rest;}
    return {...clip,enabled:false};
  })};
}

export function assertCameraCut(document:SequenceDocument,groupId:string,angle:number,frame:number) {
  const parts=cameraMembersAt(document,groupId,frame),numbers=new Set(parts.map(clip=>clip.cameraAngle!.number));
  const tracks=new Set(document.tracks.filter(track=>track.enabled).map(track=>track.id));
  if(!Number.isSafeInteger(frame)||!isCameraAngleNumber(angle)||parts.length<2||parts.length>MAX_CAMERA_ANGLES||
    numbers.size!==parts.length||!numbers.has(angle)||parts.some(clip=>!tracks.has(clip.trackId))||
    parts.some(clip=>clip.startFrame!==parts[0]!.startFrame||clipEnd(clip)!==clipEnd(parts[0]!)))
    throw new SequenceError('INVALID_RANGE','この位置のアングルが揃っていません。段の表示とクリップの開始・終了位置を確認してください。');
  return parts;
}
