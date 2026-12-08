import {useEffect,useRef,useState} from 'react';
import {frameScopes,SCOPES_COLUMNS,SCOPES_LEVELS,type FrameScopes} from '../../preview/native/frameScopes';
import {fetchSequenceStill} from './api';

async function measure(blob:Blob):Promise<FrameScopes> {
  const picture=await createImageBitmap(blob);
  try{
    const work=document.createElement('canvas');
    work.width=SCOPES_COLUMNS;
    work.height=Math.max(1,Math.min(144,Math.round(work.width*picture.height/picture.width)));
    const context=work.getContext('2d',{willReadFrequently:true});
    if(!context)throw new Error('画素の読み取り面を用意できません');
    context.drawImage(picture,0,0,work.width,work.height);
    return frameScopes(context.getImageData(0,0,work.width,work.height).data,work.width,work.height);
  }finally{picture.close();}
}

function drawScopes(result:FrameScopes,wave:HTMLCanvasElement,histogram:HTMLCanvasElement) {
  const w=wave.getContext('2d'), h=histogram.getContext('2d');
  if(!w||!h)return;
  for(const ctx of [w,h]){
    ctx.fillStyle='#121212';ctx.fillRect(0,0,ctx.canvas.width,ctx.canvas.height);
    ctx.fillStyle='#404040';
    for(let y=16;y<ctx.canvas.height;y+=16)ctx.fillRect(0,y,ctx.canvas.width,1);
  }
  const waveMax=Math.max(1,...result.waveform);
  for(let x=0;x<wave.width;x++)for(let level=0;level<SCOPES_LEVELS;level++){
    const count=result.waveform[x*SCOPES_LEVELS+level]!;
    if(!count)continue;
    w.fillStyle='rgba(209,243,214,'+(.2+.8*Math.sqrt(count/waveMax))+')';
    w.fillRect(x,SCOPES_LEVELS-1-level,1,1);
  }
  const max=Math.max(1,...result.histogram[0],...result.histogram[1],...result.histogram[2]);
  const colors=['#ff6969','#80e280','#749cff'];
  result.histogram.forEach((channel,i)=>{
    h.strokeStyle=colors[i]!;
    h.beginPath();
    channel.forEach((count,level)=>{
      const x=(histogram.width-1)*level/(SCOPES_LEVELS-1),y=(histogram.height-1)*(1-count/max);
      if(level===0)h.moveTo(x,y);else h.lineTo(x,y);
    });
    h.stroke();
  });
}

export function NativeFrameScopePanel({projectId,sessionId,revision,frame,bypass,paused,onClose}:{
  projectId:string;sessionId:string;revision:number;frame:number;bypass:boolean;paused:boolean;onClose():void;
}) {
  const wave=useRef<HTMLCanvasElement>(null),histogram=useRef<HTMLCanvasElement>(null);
  const key=JSON.stringify([projectId,sessionId,revision,frame,bypass]);
  const [result,setResult]=useState<{key:string;frame:number;data?:FrameScopes;error?:string}>();
  useEffect(()=>{
    if(!paused)return;
    const controller=new AbortController();
    const capture=async()=>{
      try{
        const picture=await fetchSequenceStill(projectId,{sessionId,revision,frame,bypass},controller.signal);
        const data=await measure(picture);
        if(!controller.signal.aborted)setResult({key,frame,data});
      }catch(error){
        if(!controller.signal.aborted)setResult({key,frame,error:error instanceof Error?error.message:'スコープの画素を読み取れません'});
      }
    };
    const timer=window.setTimeout(()=>void capture(),140);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[projectId,sessionId,revision,frame,bypass,paused,key]);
  useEffect(()=>{
    if(result?.data&&wave.current&&histogram.current)drawScopes(result.data,wave.current,histogram.current);
  },[result]);
  return <section className="native-frame-scopes" aria-label="色のスコープ" data-scope-frame={result?.data?result.frame:undefined}>
    <header><strong>色のスコープ</strong><button type="button" className="btn-ghost" onClick={onClose}>閉じる</button></header>
    <div className="native-scope-plots">
      <figure><figcaption>明るさの波形</figcaption><canvas ref={wave} role="img" aria-label="明るさの波形"
        width={SCOPES_COLUMNS} height={SCOPES_LEVELS}/></figure>
      <figure><figcaption>RGBの分布</figcaption><canvas ref={histogram} role="img" aria-label="RGBの分布"
        width={SCOPES_COLUMNS} height={SCOPES_LEVELS}/></figure>
    </div>
    {!paused?<small>一時停止すると更新します。</small>:
      result?.key!==key?<small role="status">現在のコマを測定中です…</small>:
      result.error?<small role="status">{result.error}</small>:null}
  </section>;
}
