/** お手本の動画（案件の素材ではない任意のファイル）から、字幕のあたりだけを切り出す。AI 用の JPEG と、画素を測る rgb24 を 1 回で書く。 */
import {execFile} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {promisify} from 'node:util';
import type {CropRect} from '../../shared/referenceStyle';
import {StyleMeasureError} from './errors';
const run=promisify(execFile);
export const FRAME_MAX_WIDTH=1280;
/**
 * 映像の最後のコマの時刻（秒・ffmpeg の -ss と同じ、開始時刻を引いた値）。終わりの近く（最後の 10 秒）のパケットだけ読むので長い動画でも軽い。
 * 読めない時は null（呼ぶ側は候補を絞らず、ffmpeg の失敗の見分けに任せる）。
 */
export async function lastVideoFrameSeconds(ffprobe:string,source:string,durationSeconds:number,signal:AbortSignal):Promise<number|null>{
  try{
    const {stdout}=await run(ffprobe,['-v','error','-select_streams','v:0','-read_intervals',`${Math.max(0,durationSeconds-10).toFixed(3)}%`,
      '-show_entries','packet=pts_time:stream=start_time','-of','json',source],{signal,maxBuffer:16*1024*1024,encoding:'utf8'});
    const parsed=JSON.parse(stdout) as {packets?:Array<{pts_time?:string}>;streams?:Array<{start_time?:string}>};
    const times=(parsed.packets??[]).map(p=>Number(p.pts_time)).filter(Number.isFinite);
    if(!times.length)return null;
    const start=Number(parsed.streams?.[0]?.start_time??0);
    return Math.max(...times)-(Number.isFinite(start)?start:0);
  }catch(error){if(signal.aborted)throw error;return null;}
}
/** JPEG の SOF から幅と高さを読む。JPEG でなければ null。 */
export function jpegSize(data:Uint8Array):{width:number;height:number}|null{
  if(data[0]!==0xff||data[1]!==0xd8)return null;
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  let at=2;
  while(at+9<=data.length){
    if(data[at]!==0xff)return null;
    const marker=data[at+1]!;
    if(marker===0xff){at++;continue;}
    // SOF0〜SOF15（DHT C4・JPG C8・DAC CC を除く）
    if(marker>=0xc0&&marker<=0xcf&&marker!==0xc4&&marker!==0xc8&&marker!==0xcc){
      const height=view.getUint16(at+5),width=view.getUint16(at+7);
      return width&&height?{width,height}:null;
    }
    if(marker===0xd9||marker===0xda)return null;
    at+=2+view.getUint16(at+2);
  }
  return null;
}
/**
 * 大きさは ffmpeg が実際に書いたコマから読む。ffprobe の幅は符号化の幅で、縦のスマホ動画（回転の情報つき）では
 * ffmpeg が自動で回した後の幅と違うため使わない。rgb24 は同じ絵なので「幅×高さ×3」と一致することを確かめる。
 */
export async function extractCropFrame(ffmpeg:string,source:string,seconds:number,crop:CropRect,
  out:{jpg:string;rgb:string},signal:AbortSignal):Promise<{width:number;height:number}>{
  const vf=`crop=iw:trunc(ih*${crop.height}/2)*2:0:trunc(ih*${crop.top}/2)*2,scale='min(${FRAME_MAX_WIDTH},iw)':-2`;
  try{
    await run(ffmpeg,['-v','error','-ss',seconds.toFixed(3),'-i',source,'-vf',vf,'-frames:v','1','-q:v','3','-y',out.jpg,
      '-vf',vf,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-y',out.rgb],{signal,maxBuffer:1024*1024});
  }catch(error){
    // 予備の見分け（最後のコマの時刻を読めなかった時）。最後のコマより後の時刻では ffmpeg は何も書かずに失敗する。
    if(!signal.aborted&&!(await stat(out.jpg).catch(()=>null))?.size&&/Nothing was written/.test(String((error as {stderr?:unknown}).stderr??'')))
      throw new StyleMeasureError('FRAME_EMPTY','この時刻にはコマがありませんでした');
    throw error;
  }
  const size=jpegSize(await readFile(out.jpg)),bytes=(await stat(out.rgb)).size;
  if(!size||bytes!==size.width*size.height*3)throw new StyleMeasureError('FRAME_FAILED','コマを切り出せませんでした');
  return size;
}
