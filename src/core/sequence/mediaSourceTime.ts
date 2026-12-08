import { clipEnd, isMediaContent, sourceTimeAt, type MediaRateRamp, type SequenceClip } from './model';
import { addTime, divideTime, multiplyTime, rational, subtractTime, timeNumber, type Rational } from './time';

export function isReverseMedia(clip: SequenceClip): boolean {
  return isMediaContent(clip.content) && clip.content.direction === 'reverse';
}

export function hasRateRamp(clip: SequenceClip): boolean {
  return isMediaContent(clip.content) && clip.content.rateRamp !== undefined;
}

export function hasMappedMedia(clip: SequenceClip): boolean {
  return isReverseMedia(clip) || hasRateRamp(clip);
}

/** Integral of smoothstep: both ends have a flat rate derivative. */
function rampIntegrator(ramp: MediaRateRamp): (frame:number)=>number {
  const start = timeNumber(ramp.start), end = timeNumber(ramp.end), length = ramp.lengthFrames;
  const total=(start+end)*length/2;
  return frame=>{
    if(frame<=0)return start*frame;
    if(frame>=length)return total+(frame-length)*end;
    const x=frame/length;
    return start*frame+(end-start)*length*x*x*x*(1-x/2);
  };
}

export function rampDistanceFrames(ramp: MediaRateRamp): (local:number)=>number {
  const integral=rampIntegrator(ramp),origin=integral(ramp.offsetFrames);
  return local=>integral(ramp.offsetFrames+local)-origin;
}

export function rampRateAtFrame(ramp: MediaRateRamp): (local:number)=>number {
  const start=timeNumber(ramp.start), change=timeNumber(ramp.end)-start;
  return local=>{
    const x=Math.max(0,Math.min(1,(ramp.offsetFrames+local)/ramp.lengthFrames));
    return start+change*x*x*(3-2*x);
  };
}

function storedSourceAt(clip:SequenceClip, frame:number, fps:Rational):Rational {
  if (!isMediaContent(clip.content) || !clip.content.rateRamp) return sourceTimeAt(clip,frame,fps);
  const ramp=clip.content.rateRamp, hz=timeNumber(fps), integral=rampIntegrator(ramp);
  // Quantize the absolute integral (each fragment uses the same origin).
  const sample=(offset:number)=>rational(Math.round(integral(offset)/hz*1e9),1e9);
  return addTime(clip.content.sourceIn,subtractTime(sample(ramp.offsetFrames+frame-clip.startFrame),sample(ramp.offsetFrames)));
}

/** Translate an edit boundary. A reversed clip starts at its exclusive source end. */
export function mediaSourceBoundaryAt(clip: SequenceClip, frame: number, fps: Rational): Rational {
  return storedSourceAt(clip, isReverseMedia(clip) ? clipEnd(clip) - (frame - clip.startFrame) : frame, fps);
}

/** Translate a displayed timeline sample. Reverse visits the same samples as forward in reverse order. */
export function mediaSourceSampleAt(clip: SequenceClip, frame: number, fps: Rational): Rational {
  return storedSourceAt(clip, isReverseMedia(clip) ? mirrorMediaSample(frame, clip.startFrame, clipEnd(clip)) : frame, fps);
}

/** The ordered source interval used by the half-open timeline interval [from, to). */
export function mediaSourceRange(clip: SequenceClip, from: number, to: number, fps: Rational) {
  const first = mediaSourceBoundaryAt(clip, from, fps), second = mediaSourceBoundaryAt(clip, to, fps);
  return isReverseMedia(clip) ? { start: second, end: first } : { start: first, end: second };
}

export function mediaTimelineBoundaryAt(clip: SequenceClip, sourceTime: Rational, fps: Rational): Rational {
  if (!isMediaContent(clip.content)) throw new Error('A media clip is required');
  const distance = subtractTime(sourceTime,clip.content.sourceIn);
  const ramp=clip.content.rateRamp;
  let frames:Rational;
  if(!ramp)frames=multiplyTime(divideTime(distance, clip.content.rate), fps);
  else {
    const integrate=rampDistanceFrames(ramp), target=timeNumber(distance)*timeNumber(fps), minimum=Math.min(timeNumber(ramp.start),timeNumber(ramp.end));
    let left=Math.min(0,target/minimum)-1,right=Math.max(0,target/minimum)+1;
    for(let iteration=0;iteration<52;iteration++){
      const middle=(left+right)/2;
      if(integrate(middle)<target)left=middle;else right=middle;
    }
    frames=rational(Math.round((left+right)/2*1e6),1e6);
  }
  return isReverseMedia(clip) ? subtractTime(rational(clipEnd(clip)), frames) : addTime(rational(clip.startFrame), frames);
}

/** Mirror a discrete display or audio sample in the half-open output interval. */
export function mirrorMediaSample(sample: number, start: number, end: number): number {
  return start + (end - 1 - sample);
}
