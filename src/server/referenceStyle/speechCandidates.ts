/** お手本の声のある区間から、字幕が映っていそうなコマの時刻を選ぶ（設計 §5「発話の区間から自動で候補を出し」）。 */
import {spawn} from 'node:child_process';
export const RMS_HOP_SECONDS=0.01,SPEECH_DB=-40;
/** 8kHz・1ch で 10ms ごとの RMS。音声が無い・読めない時は空（等間隔の候補に任せる）。 */
export async function readSpeechRms(ffmpeg:string,source:string,signal:AbortSignal):Promise<Float32Array>{
  const child=spawn(ffmpeg,['-v','error','-i',source,'-vn','-map','0:a:0','-ac','1','-ar','8000','-f','s16le','pipe:1'],{stdio:['ignore','pipe','ignore'],signal});
  const values:number[]=[];let carry:Buffer=Buffer.alloc(0),sum=0,count=0;
  child.stdout.on('data',(chunk:Buffer)=>{
    const buffer=carry.length?Buffer.concat([carry,chunk]):chunk,usable=buffer.length-(buffer.length%2);
    for(let i=0;i<usable;i+=2){const s=buffer.readInt16LE(i)/32768;sum+=s*s;if(++count===80){values.push(Math.sqrt(sum/80));sum=0;count=0;}}
    carry=buffer.subarray(usable);
  });
  const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  return code===0?Float32Array.from(values):new Float32Array(0);
}
/** 声のある区間（0.3 秒未満の切れ目はつなぐ・0.6 秒以上の物だけ）の中の時刻。round を進めると区間の中で位置をずらす。足りない分は区間から離れた等間隔で埋める（短い動画では離す幅を縮めて数をそろえる）。 */
export function speechCandidateTimes(rms:Float32Array,durationSeconds:number,count=16,round=0):number[]{
  const runs:Array<{start:number;end:number}>=[];let open=-1;
  for(let i=0;i<=rms.length;i++){
    const voiced=i<rms.length&&20*Math.log10(Math.max(rms[i]!,1e-9))>SPEECH_DB;
    if(voiced&&open<0)open=i;
    if(!voiced&&open>=0){const start=open*RMS_HOP_SECONDS,end=i*RMS_HOP_SECONDS,last=runs.at(-1);
      if(last&&start-last.end<0.3)last.end=end;else runs.push({start,end});open=-1;}
  }
  // 音が映像より長い時、映像の終わりより後の声は候補の枠を使わない（終わりをまたぐ区間は終わりで切る）。
  const usable=runs.filter(run=>run.start<durationSeconds).map(run=>({start:run.start,end:Math.min(run.end,durationSeconds)})).filter(run=>run.end-run.start>=0.6),offset=((0.5+0.2*round)%1+1)%1;
  const picked=usable.length>count?Array.from({length:count},(_,n)=>usable[Math.floor((n+0.5)*usable.length/count)]!):usable;
  const times=picked.map(run=>run.start+(run.end-run.start)*offset),gap=Math.min(0.5,durationSeconds/(count*2));
  for(let n=0;times.length<count&&n<count*4;n++){
    const t=durationSeconds*(0.05+0.9*(((n+round*0.37)%count)+0.5)/count);
    if(times.every(x=>Math.abs(x-t)>=gap))times.push(t);
  }
  return times.filter(t=>t>=0&&t<durationSeconds).map(t=>Math.round(t*1000)/1000).sort((a,b)=>a-b).slice(0,count);
}
