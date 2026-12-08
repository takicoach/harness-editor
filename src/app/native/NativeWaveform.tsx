import {reportEditorError} from './notificationHistory';
import {acquireWaveform,peekWaveformTile,putWaveformTile} from './waveformCache';
import {clipWaveformBins,tileBinsNeeded,waveformColumns,waveformTileRuns} from './timelineTiles';
import {waitForWaveformPreparation,waitWaveformPollInterval} from './waveformPreparation';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {SequenceClip} from '../../core/sequence/model';
import type {ScenePlan} from '../../core/sequence/scenePlan';
import type {WaveformBin,WaveformRequest,WaveformResponse} from '../../server/sequence/waveform';
import {useThemeValue} from '../layout/useThemeValue';
import {TaskProgress} from '../components/TaskProgress';
import type {WaveformViewport} from './waveformViewport';
import {waveformPresentation,waveformRequestKey as requestKey,waveformGainAt} from './waveformPresentation';

interface Props {
  projectId:string;clip:SequenceClip;plan:ScenePlan;viewport:WaveformViewport;
  height:number;displayGain:number;sourceOffsetFrames:number;displayDuration:number;displayStartFrame?:number;
  /** 段の色の名前（追加の編集配置系のトラックの役割）。替わった時に描き直す（色は canvas が継ぐ CSS 変数から読む）。 */ palette?:string;
}

export function NativeTimelineWaveform({viewport,dragging,...props}:Omit<Props,'viewport'>&{
  viewport:WaveformViewport|null;dragging:boolean;
}) {
  const visible=viewport ? {...props,viewport} : null;
  const last=useRef<Props|null>(null);
  useLayoutEffect(()=>{
    if(visible || !dragging) last.current=visible;
  },[visible,dragging]);
  const current=visible ?? (dragging ? last.current : null);
  return current && <NativeWaveform {...current}/>;
}

/** 1 要求ぶんの波形を取る。準備中なら準備の識別子ごとの問い合わせが完了を知らせてから取り直す（設計 §2-2）。 */
async function fetchWaveform(projectId:string,request:WaveformRequest,signal:AbortSignal):Promise<WaveformResponse>{
  const params=new URLSearchParams({id:projectId,asset:request.assetId,stream:String(request.streamIndex),rateNum:String(request.rate.num),rateDen:String(request.rate.den),
    sourceInNum:String(request.sourceIn.num),sourceInDen:String(request.sourceIn.den),fpsNum:String(request.fps.num),fpsDen:String(request.fps.den),
    startFrame:String(request.startFrame),frameCount:String(request.frameCount),clipFrames:String(request.clipFrames),bins:String(request.bins),loop:request.loop?'1':'0'});
  for(let attempt=0;;attempt++){
    const response=await fetch(`/api/sequence/waveform?${params}`,{signal}),body=await response.json();
    // 503 はサーバの一時的な混雑: 失敗にせず、待ってから取り直す（上限は準備中と共通）。
    if(response.status===503&&attempt<3){await waitWaveformPollInterval(signal);continue;}
    if(!response.ok||body.state==='failed')throw new Error(body.error??'波形を準備できませんでした');
    if(body.state==='preparing'){
      if(attempt>=3||typeof body.preparationId!=='string')throw new Error('波形の準備状態を確認できませんでした');
      await waitForWaveformPreparation(projectId,body.preparationId,signal);continue;
    }
    const value=body as WaveformResponse;
    if(value.version!==1||value.precision!=='prepared-pcm-sample-floor'||!Number.isSafeInteger(value.sampleRate)||value.sampleRate<=0||!value.request||requestKey(value.request)!==requestKey(request)
      ||!Array.isArray(value.bins)||value.bins.length!==request.bins||value.bins.some(bin=>![bin.peak,bin.rms,bin.samples].every(Number.isFinite)||bin.peak<0||bin.rms<0||!Number.isSafeInteger(bin.samples)||bin.samples<0))throw new Error('波形データが要求した範囲と一致しません');
    return value;
  }
}

/** A bounded source envelope; audio mixing continues to use the shared mixer. */
export function NativeWaveform({projectId,clip,plan,viewport,height,displayGain,sourceOffsetFrames,displayDuration,displayStartFrame=clip.startFrame+sourceOffsetFrames,palette}:Props){
  const canvas=useRef<HTMLCanvasElement>(null),theme=useThemeValue(),held=useRef(new Map<string,WaveformBin[]>());
  const [loaded,setLoaded]=useState<{key:string;data:WaveformResponse}|null>(null),[failed,setFailed]=useState<{key:string;message:string}|null>(null),[retry,setRetry]=useState(0),[,setTileVersion]=useState(0);
  const presentation=waveformPresentation(clip,plan.document.fps,viewport,sourceOffsetFrames,displayStartFrame,displayDuration);
  const request=presentation.ok?presentation.request:null;
  const fingerprint=request?plan.document.assets.find(asset=>asset.id===request.assetId)?.fingerprint:null;
  // タイムラインの行はタイル（timelineTiles.ts）で取る: 鍵は素材・時計と「ズームの段階 × タイル番号」。送っても見えているタイルの鍵は変わらず、
  // 手元にあるタイルはすぐ描き、足りないタイルだけを隣どうしまとめて頼む。タイルの無い呼び出し（保存カットの媒体ほか）は前と同じく範囲ごと。
  const grid=request?viewport.tiles:undefined;
  const tileKeys=grid&&request?Array.from({length:grid.last-grid.first+1},(_,i)=>JSON.stringify([projectId,fingerprint,requestKey({...request,startFrame:(grid.first+i)*grid.frames,frameCount:grid.frames,bins:grid.bins})])):null;
  // 描いているタイルはこの部品が持ち続ける（共有の LRU が他の行のために捨てても、描き直しで空白にして取り直さない）。LRU の上限は使われていないタイルに効く。
  const tileBins=tileKeys?.map(tile=>peekWaveformTile(tile)??held.current.get(tile))??null,missing=tileBins&&grid?tileBins.flatMap((bins,i)=>bins?[]:[grid.first+i]):[];
  const key=tileKeys?JSON.stringify(missing.map(index=>tileKeys[index-grid!.first])):JSON.stringify([projectId,fingerprint,request?requestKey(request):null]);
  const data=!tileKeys&&request&&loaded?.key===key?loaded.data:null,complete=tileKeys?missing.length===0:!!data,shown=tileKeys?tileBins!.some(Boolean):!!data;
  const error=!presentation.ok?presentation.error:failed?.key===key?failed.message:null;
  useLayoutEffect(()=>{
    const next=new Map<string,WaveformBin[]>();
    tileKeys?.forEach((tile,i)=>{const bins=tileBins![i];if(bins)next.set(tile,bins);});
    held.current=next;
  });
  useEffect(()=>{
    // 失敗した残り（鍵が同じ）は勝手に取り直さない。届いた束で残りが減って鍵が変わった時もここで止まる。再試行は押した時（failed を消す）。
    if(!request||(tileKeys&&!missing.length)||failed?.key===key)return;
    const controller=new AbortController(),shared:ReturnType<typeof acquireWaveform>[]=[];
    const fail=(error:unknown)=>{if(!controller.signal.aborted){const message=error instanceof Error?error.message:'波形を準備できませんでした';setFailed({key,message});reportEditorError(projectId,'波形',message);}};
    // Rapid scrolling changes the requested interval; only the settled visible
    // interval starts preparation, and every obsolete request is cancelled.
    const timer=setTimeout(()=>{
      if(tileKeys&&grid){
        // 1 つの束の答えがそろってから描き直す（先に届いた束で鍵が変わると、まだ届いていない束の要求を取り消してしまうため）。
        const runs=waveformTileRuns(missing,grid.bins).map(([first,last])=>{
          const count=last-first+1,run={...request,startFrame:first*grid.frames,frameCount:count*grid.frames,bins:count*grid.bins};
          const handle=acquireWaveform(JSON.stringify([projectId,fingerprint,requestKey(run)]),signal=>fetchWaveform(projectId,run,signal));shared.push(handle);
          // クリップの終わりを跨ぐ区間はクリップの中のサンプル数で割り直す（サーバは区間の全サンプル数で割る）。
          return handle.promise.then(value=>{const bins=clipWaveformBins(run,value.sampleRate,value.bins);for(let i=0;i<count;i++)putWaveformTile(tileKeys[first+i-grid.first]!,bins.slice(i*grid.bins,(i+1)*grid.bins));});
        });
        void Promise.allSettled(runs).then(results=>{
          if(controller.signal.aborted)return;
          const rejected=results.find(result=>result.status==='rejected');setTileVersion(version=>version+1);
          if(!rejected){setFailed(null);return;}
          // 失敗は、届いたタイルを除いた残り（次に描く時の鍵）に付ける。同じ残りを勝手に取り直し続けない（再試行は押した時）。
          const message=rejected.reason instanceof Error?rejected.reason.message:'波形を準備できませんでした';
          setFailed({key:JSON.stringify(missing.map(index=>tileKeys[index-grid.first]!).filter(tile=>!peekWaveformTile(tile))),message});reportEditorError(projectId,'波形',message);
        });
        return;
      }
      const handle=acquireWaveform(key,signal=>fetchWaveform(projectId,request,signal));shared.push(handle);
      void handle.promise.then(value=>{if(!controller.signal.aborted){setLoaded({key,data:value});setFailed(null);}}).catch(fail);
    },120);
    return()=>{clearTimeout(timer);controller.abort();for(const handle of shared)handle.release();};
  },[key,retry]);
  const tileState=tileKeys?`${tileKeys.join('|')}#${tileBins!.map(bins=>bins?1:0).join('')}`:null;
  useEffect(()=>{
    const target=canvas.current;if(!target)return;
    target.width=viewport.bins;target.height=Math.max(1,Math.min(192,Math.round(height*(window.devicePixelRatio||1))));
    const context=target.getContext('2d');if(!context)return;
    context.clearRect(0,0,target.width,target.height);if(!presentation.ok)return;
    const columns=tileBins&&grid?(shown?waveformColumns(tileBins,grid.bins,tileBinsNeeded(viewport.frameCount,grid),viewport.bins):null):data?data.bins:null;
    if(!columns)return;
    const css=window.getComputedStyle(target),mid=target.height/2;
    for(const field of ['peak','rms'] as const){
      context.fillStyle=css.getPropertyValue(`--wave-${field}`).trim()||(field==='peak'?'rgba(96,118,150,.30)':'rgba(96,118,150,.55)');
      for(let i=0;i<columns.length;i++){
        const column=columns[i];if(!column)continue;
        const localFrame=viewport.startFrame+(i+.5)*viewport.frameCount/viewport.bins;
        const amplitude=Math.min(1,column[field]*waveformGainAt(plan,presentation.clip,localFrame)*displayGain),bar=amplitude*target.height;
        context.fillRect(i,mid-bar/2,1,bar);
      }
    }
  },[data,tileState,plan,clip,viewport.startFrame,viewport.frameCount,viewport.bins,height,displayGain,sourceOffsetFrames,displayStartFrame,displayDuration,theme,palette]);
  return <div className="native-waveform" style={{left:viewport.left,width:viewport.width,height}} title="素材の波形（音量の目安）">
    <canvas ref={canvas} style={{width:'100%',height:'100%'}} aria-label={`${clip.name}の音声波形`} role="img" data-native-waveform={complete?'ready':error?'error':'loading'} data-waveform-start={viewport.startFrame} data-waveform-frames={viewport.frameCount}/>
    {!presentation.ok?<span className="native-waveform-status" role="status" title={error??undefined}>この範囲の波形を表示できません</span>:error?<button className="native-waveform-status" aria-label={`${clip.name}の波形を再読み込み`} title={error} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();setFailed(null);setRetry(value=>value+1);}}>波形を再試行</button>:!shown&&<span className="native-waveform-status"><TaskProgress compact label="波形を準備中…"/></span>}
  </div>;
}
