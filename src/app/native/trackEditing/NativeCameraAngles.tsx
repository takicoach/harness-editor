import type { NativeCameraAnglesProps, NativeCameraDialogProps } from '../trackPanelProps';
import {useEffect,useRef,useState} from 'react';
import {clipEnd,type SequenceClip,type SequenceDocument} from '../../../core/sequence/model';
import {mediaSourceSampleAt} from '../../../core/sequence/mediaSourceTime';
import {timeNumber} from '../../../core/sequence/time';
import {useFocusTrap} from '../../useFocusTrap';
import {thumbTimeKey} from '../frameThumbnails';
import {useFrameThumbnails} from '../useFrameThumbnails';
import {isEscape} from '../keyboard';

export function NativeCameraDialog({videos,audio,onClose,onCreate}:NativeCameraDialogProps){
  const dialog=useRef<HTMLFormElement>(null);
  const [audioId,setAudioId]=useState(audio[0]?.id??''),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  useFocusTrap(dialog);
  useEffect(()=>{
    const focus=document.activeElement as HTMLElement|null;
    dialog.current?.querySelector('select')?.focus();
    return ()=>focus?.focus({preventScroll:true});
  },[]);
  return <div className="native-dialog-backdrop" onClick={()=>{if(!busy)onClose();}}>
    <form ref={dialog} className="native-dialog" role="dialog" aria-modal="true" aria-label="アングルの組を作る"
      onClick={event=>event.stopPropagation()} onKeyDown={event=>{
        event.stopPropagation();if(isEscape(event.nativeEvent)&&!busy){event.preventDefault();onClose();}
      }} onSubmit={event=>{
        event.preventDefault();if(busy)return;setBusy(true);setError(false);
        void onCreate(audioId||null).then(ok=>{if(ok)onClose();else setError(true);},()=>setError(true)).finally(()=>setBusy(false));
      }}>
      <div className="native-dialog-head"><strong>アングルの組を作る</strong></div>
      <ol>{videos.map(video=><li key={video.id}>{video.name}</li>)}</ol>
      <label>組で使う音声<select aria-label="組で使う音声" value={audioId} disabled={busy} onChange={event=>setAudioId(event.target.value)}>
        {audio.map(clip=><option key={clip.id} value={clip.id}>{clip.name}</option>)}
        <option value="">アングルの音声を使わない</option>
      </select></label>
      {error&&<p role="alert">組を作れませんでした。映像の位置、長さ、トラックのロックを確認してください。</p>}
      <div className="export-actions">
        <button type="button" disabled={busy} onClick={onClose}>キャンセル</button>
        <button type="submit" className="export-start" disabled={busy}>組を作成</button>
      </div>
    </form>
  </div>;
}

function AnglePicture({clip,document,projectId,frame}:{clip:SequenceClip;document:SequenceDocument;projectId:string;frame:number}){
  const content=clip.content.kind==='video'?clip.content:null;
  const asset=content&&document.assets.find(item=>item.id===content.assetId);
  const step=Math.max(1,Math.round(timeNumber(document.fps)/5));
  const shown=Math.min(clipEnd(clip)-1,clip.startFrame+Math.floor((frame-clip.startFrame)/step)*step);
  const time=content?(content.heldSourceTime??mediaSourceSampleAt(clip,shown,document.fps)):null;
  const images=useFrameThumbnails(content&&asset?{projectId,assetId:content.assetId,streamIndex:content.streamIndex,fingerprint:asset.fingerprint}:null,
    time?[time]:[],false,false,document.revision);
  const last=useRef<string>();
  const current=time?images.get(thumbTimeKey(time)):undefined;
  useEffect(()=>{if(current)last.current=current;},[current]);
  const source=current??last.current;
  return source?<img src={source} alt="" draggable={false}/>:<span>コマを取得中</span>;
}

export function NativeCameraAngles({document,projectId,frame,clips,disabled,onAngle,keyLabel}:NativeCameraAnglesProps){
  return <aside className="native-camera-angles" aria-label="アングル">
    {clips.map(clip=>{
      const number=clip.cameraAngle!.number,shortcut=keyLabel(number);
      return <button key={number} type="button" aria-pressed={clip.enabled!==false} disabled={disabled}
        aria-label={`アングル ${number} ${clip.name}`} onClick={()=>onAngle(number)}>
        <AnglePicture key={clip.content.kind==='video'?clip.content.assetId:clip.id} clip={clip} document={document} projectId={projectId} frame={frame}/>
        <span>{number} · {clip.name}{shortcut?`（${shortcut}）`:''}</span>
      </button>;
    })}
  </aside>;
}
