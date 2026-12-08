import type { ScenePlan } from '../../core/sequence/scenePlan';
import {mirrorMediaSample,rampDistanceFrames,rampRateAtFrame} from '../../core/sequence/mediaSourceTime';
import type {ClipContent,SequenceClip} from '../../core/sequence/model';
import { addTime,subtractTime,floorTime,ceilTime, compareTime, divideTime, frameSeconds, multiplyTime, rational, timeNumber, type Rational } from '../../core/sequence/time';
import {sourceWindowCoordinates,type PcmSourceWindow} from './sourceWindowPcm';
import {RAMP_FILTER_RADIUS,rampLowpassWeights} from './rampLowpass';
import {clipTone,clipToneRadius,limitClipSample} from './clipAudioFilters';

/** Read-only mixing view; a shuttle changes its clock without changing the
 * stored document or the visual ScenePlan. */
export interface AudioMixPlan {
  document: Pick<ScenePlan['document'], 'fps' | 'sequenceEndFrame'>;
  audibleClips: readonly SequenceClip[];
  audioGain(clip: SequenceClip, frame: number): number;
  audioPan?(clip:SequenceClip):number;
}
export interface AudioTrackPeak {left:number;right:number}

/** PCM has already been decoded and, where needed, pitch-preserving time-stretched. */
export interface PreparedPcm {
  sampleRate: number;
  channels: readonly Float32Array<ArrayBuffer>[];
  assetId: string;
  streamIndex: number;
  rate: Rational;
}
/** A preloaded window exposes the same samples without retaining an entire source. */
export interface WindowedPcm extends Omit<PreparedPcm, 'channels'> {
  sampleCount: number;
  sample(channel: number, index: number): number;
}
export type SourceWindowPcm = (PreparedPcm | WindowedPcm) & {kind:'source-window-pcm';sourceWindow:PcmSourceWindow};
export type PcmSource = PreparedPcm | WindowedPcm | SourceWindowPcm;
export const pcmClipKey=(clipId:string)=>`@clip:${clipId}`;
const bounded=(pcm:PcmSource):pcm is SourceWindowPcm=>'kind' in pcm&&pcm.kind==='source-window-pcm';
function sourceForClip(sources:ReadonlyMap<string,PcmSource>,clip:SequenceClip) {
  const c=clip.content;if(c.kind!=='audio')throw new Error('音声クリップではありません');
  const explicit=sources.has(pcmClipKey(clip.id)),key=explicit?pcmClipKey(clip.id):pcmKey(c.assetId,c.streamIndex,pcmPreparationRate(c)),pcm=sources.get(key);
  if(c.rateRamp&&explicit)throw new Error('途中の速度変更には等速の素材PCMが必要です');
  if(pcm&&bounded(pcm)!==explicit)throw new Error(`区間限定PCMはクリップごとに指定してください: ${clip.id}`);
  return {key,pcm};
}
export function pcmLength(pcm: PcmSource): number { return 'sample' in pcm ? pcm.sampleCount : pcm.channels[0]?.length ?? 0; }
export interface PcmRange { from: number; to: number }

/** Adoption bound for the existing whole-asset PCM path. This does not claim
 * that the underlying DSP was processed with isolated source context. */
function ownBounds(clip:SequenceClip,fps:Rational,pcm:PcmSource,outputRate:number){
  const own=clip.insertOwnSpeed;if(!own||bounded(pcm))return undefined;
  const {sourceStart,sourceEnd}=own.source;
  // The whole-asset PCM coordinate may have a fractional first position. Keep
  // its left interpolation tap so registration alone leaves the audio intact.
  return {first:floorTime(multiplyTime(divideTime(sourceStart,own.rate),rational(pcm.sampleRate))),
    last:ceilTime(multiplyTime(divideTime(sourceEnd,own.rate),rational(pcm.sampleRate))),
    timelineEnd:ceilTime(multiplyTime(addTime(frameSeconds(clip.startFrame,fps),divideTime(subtractTime(sourceEnd,sourceStart),own.rate)),rational(outputRate)))};
}

type AudioContent = Extract<ClipContent,{kind:'audio'}>;
export function pcmPreparationRate(content:AudioContent):Rational {
  return content.rateRamp ? rational(1) : content.rate;
}

/** Use identical coordinates for playing samples and requesting their source windows. */
function pcmPosition(content:AudioContent,startFrame:number,fps:number,outputRate:number,pcmRate:number,start:number,end:number) {
  const offset=timeNumber(content.sourceIn), begin=startFrame/fps;
  const ramp=content.rateRamp,remap=ramp?rampDistanceFrames(ramp):undefined,rateAt=ramp?rampRateAtFrame(ramp):undefined;
  const origin=remap?offset:offset/timeNumber(content.rate);
  const secondsAt=(output:number)=>(content.direction==='reverse'?mirrorMediaSample(output,start,end):output)/outputRate;
  return {
    at(output:number){
      const seconds=secondsAt(output);
      return remap?(origin+remap((seconds-begin)*fps)/fps)*pcmRate:(origin+seconds-begin)*pcmRate;
    },
    rampSpeed:rateAt?(output:number)=>rateAt((secondsAt(output)-begin)*fps)*pcmRate/outputRate:undefined,
  };
}

/** Source windows needed for a block, including interpolation at loop boundaries. */
export function pcmReadRanges(plan: AudioMixPlan, sources: ReadonlyMap<string, PcmSource>, start: number, count: number, sampleRate = 48000): Map<string, PcmRange[]> {
  const result = new Map<string, PcmRange[]>(), fps = timeNumber(plan.document.fps), end = sequenceSampleCount(plan, sampleRate);
  for (const clip of plan.audibleClips) {
    const content = clip.content; if (content.kind !== 'audio') continue;
    const {key,pcm}=sourceForClip(sources,clip);
    const clipStart = ceilTime(multiplyTime(frameSeconds(clip.startFrame, plan.document.fps), rational(sampleRate)));
    const clipEnd = ceilTime(multiplyTime(frameSeconds(clip.startFrame + clip.durationFrames, plan.document.fps), rational(sampleRate)));
    const outputFrom = Math.max(start, clipStart);
    const own=pcm?ownBounds(clip,plan.document.fps,pcm,sampleRate):undefined;
    const outputTo = Math.min(start + count, end, own?.timelineEnd??Infinity,clipEnd);
    if (outputFrom >= outputTo) continue;
    const pad=clipToneRadius(content.audioEffects);
    const from=Math.max(outputFrom-pad,clipStart);
    const to=Math.min(outputTo+pad,end,own?.timelineEnd??Infinity,clipEnd);
    if (!pcm) throw new Error(`音声の準備ができていません: ${clip.id}`);
    const length = pcmLength(pcm); if (!length) throw new Error('音声PCMが空です');
    if(bounded(pcm)) {
      if(pcm.assetId!==content.assetId||pcm.streamIndex!==content.streamIndex||compareTime(pcm.rate,content.rate)!==0)throw new Error(`音声PCMの形式が不正です: ${clip.id}`);
      const window=sourceWindowCoordinates(clip,plan.document.fps,pcm,from,to,sampleRate);
      if(!Number.isSafeInteger(length)||length<window.supportCount)throw new Error(`音声PCMが素材区間に対して不足しています: ${clip.id}`);
      const spans=result.get(key)??[];
      if(window.from<window.to) {
        const left=window.position(window.from).index,right=window.position(window.to-1).index;
        const first=Math.max(0,Math.min(left,right));
        const last=Math.min(window.supportCount,Math.max(left,right)+2);
        // A fractional source origin can leave both taps before raw sample zero.
        // Only the intersection with physical support needs a read; the mixer
        // supplies zero outside it, while retaining the first valid right tap.
        if(first<last)spans.push({from:first,to:last});
      }
      result.set(key,spans);continue;
    }
    const position=pcmPosition(content,clip.startFrame,fps,sampleRate,pcm.sampleRate,clipStart,clipEnd).at;
    // Modular normalization can round a value immediately next to an integer in
    // either direction. One guard sample on each side covers that FP boundary.
    const left=position(from),right=position(to-1);
    const filterPad=content.rateRamp&&Math.max(timeNumber(content.rateRamp.start),timeNumber(content.rateRamp.end))*pcm.sampleRate>sampleRate
      ? RAMP_FILTER_RADIUS : 0;
    const first = Math.floor(Math.min(left,right)) - 1 - filterPad, last = Math.floor(Math.max(left,right)) + 3 + filterPad, spans = result.get(key) ?? [];
    if (content.loop) {
      const at = ((first % length) + length) % length, size = last - first;
      if (size >= length) spans.push({ from: 0, to: length });
      else { spans.push({ from: at, to: Math.min(length, at + size) }); if (at + size > length) spans.push({ from: 0, to: at + size - length }); }
    } else if (last > 0 && first < length) {
      const lo=Math.max(0,first,own?.first??0),hi=Math.min(length,last,own?.last??length);
      if(lo<hi)spans.push({from:lo,to:hi});
    }
    result.set(key, spans);
  }
  for (const [key, ranges] of result) {
    const merged: PcmRange[] = [];
    for (const range of ranges.sort((a,b) => a.from - b.from)) {
      const previous = merged.at(-1);
      if (previous && previous.to >= range.from) previous.to = Math.max(previous.to, range.to); else merged.push({ ...range });
    }
    result.set(key, merged);
  }
  return result;
}
export function pcmKey(assetId: string, streamIndex: number, rate: Rational): string {
  const normalized = rational(rate.num, rate.den);
  return `${assetId}:${streamIndex}:${normalized.num}/${normalized.den}`;
}
export function sequenceSampleCount(plan: Pick<AudioMixPlan, 'document'>, sampleRate: number): number {
  return ceilTime(multiplyTime(divideTime(rational(plan.document.sequenceEndFrame), plan.document.fps), rational(sampleRate)));
}

/** Stateless block mixer: offline export and the audio transport request the same sample indices. */
export function mixAudioBlock(plan: AudioMixPlan, sources: ReadonlyMap<string, PcmSource>, startSample: number, sampleCount: number, sampleRate = 48000,
  trackPeaks?: Map<string,AudioTrackPeak>): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  if (![startSample, sampleCount, sampleRate].every(Number.isSafeInteger) || startSample < 0 || sampleCount < 0 || sampleRate <= 0) throw new Error('音声サンプル範囲が不正です');
  const left = new Float32Array(sampleCount), right = new Float32Array(sampleCount);
  const tracks = trackPeaks ? new Map<string,[Float32Array,Float32Array]>() : undefined;
  trackPeaks?.clear();
  const fps = timeNumber(plan.document.fps), sequenceEnd = sequenceSampleCount(plan, sampleRate);
  for (const clip of plan.audibleClips) {
    const content = clip.content;
    if (content.kind !== 'audio') continue;
    const {pcm}=sourceForClip(sources,clip);
    const clipStart = ceilTime(multiplyTime(frameSeconds(clip.startFrame, plan.document.fps), rational(sampleRate)));
    const clipEnd = ceilTime(multiplyTime(frameSeconds(clip.startFrame + clip.durationFrames, plan.document.fps), rational(sampleRate)));
    const own=pcm?ownBounds(clip,plan.document.fps,pcm,sampleRate):undefined;
    const from = Math.max(startSample, clipStart), to = Math.min(startSample + sampleCount, clipEnd, sequenceEnd,own?.timelineEnd??Infinity);
    if (from >= to) continue;
    if (!pcm) throw new Error(`音声の準備ができていません: ${clip.id}`);
    const length = pcmLength(pcm);
    if (!Number.isSafeInteger(length) || !length || !Number.isSafeInteger(pcm.sampleRate) || pcm.sampleRate <= 0
      || (!('sample' in pcm) && (pcm.channels.length > 2 || pcm.channels.some(channel => channel.length !== length)))
      || pcm.assetId !== content.assetId || pcm.streamIndex !== content.streamIndex || compareTime(pcm.rate, pcmPreparationRate(content)) !== 0) throw new Error(`音声PCMの形式が不正です: ${clip.id}`);
    const {at:sourcePosition,rampSpeed}=pcmPosition(content,clip.startFrame,fps,sampleRate,pcm.sampleRate,clipStart,clipEnd);
    const pad=clipToneRadius(content.audioEffects);
    const tone=pad?clipTone(sampleRate,content.audioEffects!):undefined;
    const normalization=10**((content.audioEffects?.normalizationDb??0)/20);
    const tonePcm=tone?[new Float64Array(sampleCount+2*pad),new Float64Array(sampleCount+2*pad)] as const:undefined;
    const renderFrom=Math.max(from-pad,clipStart),renderTo=Math.min(to+pad,clipEnd,sequenceEnd,own?.timelineEnd??Infinity);
    const window=bounded(pcm)?sourceWindowCoordinates(clip,plan.document.fps,pcm,renderFrom,renderTo,sampleRate):undefined;
    if(window&&length<window.supportCount)throw new Error(`音声PCMが素材区間に対して不足しています: ${clip.id}`);
    const pan=plan.audioPan?.(clip)??0, leftPan=1-Math.max(0,pan), rightPan=1+Math.min(0,pan);
    let trackPcm = tracks?.get(clip.trackId);
    if (tracks && !trackPcm) {
      trackPcm = [new Float32Array(sampleCount),new Float32Array(sampleCount)];
      tracks.set(clip.trackId,trackPcm);
    }
    const ceiling=content.audioEffects?.ceilingDb;
    const limit=ceiling===undefined?undefined:10**(ceiling/20);
    const outputGain=(sample:number)=>normalization*plan.audioGain(clip,Math.max(clip.startFrame,sample/sampleRate*fps));
    const mix=(channel:number,destination:number,value:number)=>{
      const output=value*(channel===0?leftPan:rightPan);
      (channel===0?left:right)[destination]!+=output;
      if(trackPcm)trackPcm[channel]![destination]!+=output;
    };
    const mixStereo=(destination:number,first:number,second:number)=>{
      const peak=limit===undefined?0:Math.max(Math.abs(first),Math.abs(second));
      const scale=limit!==undefined&&peak>0?limitClipSample(peak,limit)/peak:1;
      mix(0,destination,first*scale);
      mix(1,destination,second*scale);
    };
    for (let sample = window?window.from:renderFrom; sample < (window?window.to:renderTo); sample++) {
      let position = sourcePosition(sample);
      if (content.loop) position = ((position % length) + length) % length;
      const point=window?.position(sample),index = point?point.index:Math.floor(position), fraction = point?point.fraction:position-index;
      // The exact sample gate above already proves this sample is at/after
      // clip.startFrame. Floating conversion can round an NTSC join just below
      // that frame and incorrectly mute its first sample; preserve that bound.
      const gain = tonePcm?1:outputGain(sample), destination = sample - startSample;
      const support=window?window.supportCount:Math.min(length,own?.last??length),supportStart=own?.first??0;
      const speed=rampSpeed?.(sample)??1;
      const weights=speed>1&&index>=supportStart&&index<support?rampLowpassWeights(speed,fraction):undefined;
      const strength=Math.min(1,(speed-1)*8);
      let first=0;
      for (let channel = 0; channel < 2; channel++) {
        const read = (at: number) => 'sample' in pcm ? pcm.sample(channel, at) : (pcm.channels[channel] ?? pcm.channels[0]!)[at]!;
        const a = index >= supportStart && index < support ? read(index) : 0;
        const nextIndex = content.loop ? (index + 1) % length : index + 1;
        const b = nextIndex >= supportStart && nextIndex < support ? read(nextIndex) : 0;
        let value=a+(b-a)*fraction;
        if(weights){
          let filtered=0;
          const first=index-(weights.length>>1);
          for(let i=0;i<weights.length;i++)filtered+=weights[i]!*read(Math.max(supportStart,Math.min(support-1,first+i)));
          value+=(filtered-value)*strength;
        }
        if(tonePcm)tonePcm[channel]![destination+pad]=value;
        else if(limit===undefined)mix(channel,destination,value*gain);
        else if(channel===0)first=value*gain;
        else mixStereo(destination,first,value*gain);
      }
    }
    if(tone&&tonePcm)for(let sample=from;sample<to;sample++){
      const gain=outputGain(sample),destination=sample-startSample;
      mixStereo(destination,tone(tonePcm[0],destination+pad)*gain,tone(tonePcm[1],destination+pad)*gain);
    }
  }
  if (tracks && trackPeaks) for (const [track,[a,b]] of tracks) {
    let leftPeak=0,rightPeak=0;
    for (let i=0;i<sampleCount;i++) {
      leftPeak=Math.max(leftPeak,Math.abs(a[i]!));
      rightPeak=Math.max(rightPeak,Math.abs(b[i]!));
    }
    trackPeaks.set(track,{left:leftPeak,right:rightPeak});
  }
  return [left, right];
}
