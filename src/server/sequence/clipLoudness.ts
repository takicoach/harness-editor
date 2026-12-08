import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mediaSourceRange} from '../../core/sequence/mediaSourceTime';
import {NORMALIZATION_MAX_DB,NORMALIZATION_MIN_DB,ROLE_TARGET_LUFS,type ClipAudioRole} from '../../core/sequence/clipAudioEffects';
import {clipEnd,type SequenceClip,type SequenceDocument} from '../../core/sequence/model';
import {rational,timeNumber} from '../../core/sequence/time';
import {buildMeasureArgs,parseLoudnormJson} from '../buildNormalizeArgs';
import {HttpError} from '../http';
import {resolveFfmpegBin} from '../resolveFfmpeg';
import {ffmpegLane,withFfmpegSlot} from './ffmpegGate';
import {prepareSequenceAudio} from './media';

export function normalizationGainDb(role:ClipAudioRole,integrated:number,truePeak:number):number|null {
  if(!Number.isFinite(integrated)||!Number.isFinite(truePeak))return null;
  const desired=Math.min(ROLE_TARGET_LUFS[role]-integrated,-1.5-truePeak,NORMALIZATION_MAX_DB);
  return Math.round(Math.max(NORMALIZATION_MIN_DB,desired)*100)/100;
}

/** Measure the selected source interval before clip, track and mix gain. */
export async function measureClipLoudness(directory:string,document:SequenceDocument,clip:SequenceClip,signal:AbortSignal) {
  const content=clip.content;
  if(content.kind!=='audio')throw new HttpError(400,'音声クリップを選んでください。');
  const asset=document.assets.find(item=>item.id===content.assetId);
  if(!asset)throw new HttpError(422,'音声の素材を確認できません。');
  const ffmpeg=resolveFfmpegBin();
  if(!ffmpeg.ok)throw new HttpError(503,'音量を測る機能を起動できません。');
  const pcm=await prepareSequenceAudio(directory,asset,content.streamIndex,rational(1),signal);
  const span=mediaSourceRange(clip,clip.startFrame,clipEnd(clip),document.fps);
  const start=Math.max(0,Math.round(timeNumber(span.start)*pcm.sampleRate));
  const end=Math.min(pcm.sampleCount,Math.round(timeNumber(span.end)*pcm.sampleRate));
  if(end-start<pcm.sampleRate*.4)throw new HttpError(422,'ラウドネスを測るには0.4秒以上の音声が必要です。');
  const role=content.audioEffects?.treatmentRole??content.role;
  const targetLufs=ROLE_TARGET_LUFS[role];
  const args=buildMeasureArgs({input:pcm.file,targetLufs});
  args.splice(1,0,'-f','f32le','-ar',String(pcm.sampleRate),'-ac',String(pcm.channels),
    '-ss',(start/pcm.sampleRate).toFixed(8));
  const filter=args.indexOf('-af')+1;
  args[filter]=`atrim=duration=${((end-start)/pcm.sampleRate).toFixed(8)},${args[filter]}`;
  const {stderr}=await withFfmpegSlot(ffmpegLane('waveform'),signal,async()=>{
    try{return await promisify(execFile)(ffmpeg.bin,args,{signal,timeout:90_000,maxBuffer:1024*1024});}
    catch(error){if(signal.aborted)throw error;throw new HttpError(422,'素材のラウドネスを測れませんでした。');}
  });
  const measured=parseLoudnormJson(stderr);
  if(!measured)throw new HttpError(422,'測定結果を読み取れませんでした。');
  const measuredLufs=Number(measured.input_i),peak=Number(measured.input_tp);
  const gainDb=normalizationGainDb(role,measuredLufs,peak);
  if(gainDb===null)throw new HttpError(422,'無音または音量が小さすぎて、ラウドネスを測れませんでした。');
  return {targetLufs,measuredLufs,gainDb};
}
