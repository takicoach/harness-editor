import type {ClipAudioEffects} from '../../core/sequence/clipAudioEffects';

const BASS_RADIUS=64;
const SPEECH_RADIUS=192;
const TREBLE_RADIUS=16;
const filters=new Map<number,{bass:Float64Array;treble:Float64Array;rumble:Float64Array;presence:Float64Array}>();

export function clipToneRadius(effects:ClipAudioEffects|undefined):number {
  if(effects?.enhanceSpeech)return SPEECH_RADIUS;
  const eq=effects?.eq;
  return eq&&(eq.bassDb!==0||eq.trebleDb!==0)?BASS_RADIUS:0;
}

function normalizedLowPass(hz:number,radius:number,rate:number):Float64Array {
  const frequency=Math.min(.42,hz/rate);
  const values=Float64Array.from({length:radius*2+1},(_,i)=>{
    const k=i-radius;
    const window=.42+.5*Math.cos(Math.PI*k/radius)+.08*Math.cos(2*Math.PI*k/radius);
    return (k===0?2*frequency:Math.sin(2*Math.PI*frequency*k)/(Math.PI*k))*window;
  });
  const sum=values.reduce((a,b)=>a+b,0);
  return values.map(value=>value/sum);
}

/** Centred FIR shelves operate on the resampled timeline clock and never carry state across seeks. */
export function clipTone(sampleRate:number,effects:ClipAudioEffects) {
  let kernels=filters.get(sampleRate);
  if(!kernels){
    kernels={bass:normalizedLowPass(320,BASS_RADIUS,sampleRate),treble:normalizedLowPass(3500,TREBLE_RADIUS,sampleRate),
      rumble:normalizedLowPass(95,SPEECH_RADIUS,sampleRate),presence:normalizedLowPass(2800,BASS_RADIUS,sampleRate)};
    filters.set(sampleRate,kernels);
  }
  const {bass,treble,rumble,presence}=kernels;
  const eq=effects.eq??{bassDb:0,trebleDb:0};
  const lowGain=10**(eq.bassDb/20)-1,highGain=10**(eq.trebleDb/20)-1;
  const lowPass=(pcm:Float64Array,at:number,weights:Float64Array,radius:number)=>{
    let total=0;
    for(let index=0;index<weights.length;index++)total+=pcm[at-radius+index]!*weights[index]!;
    return total;
  };
  return (pcm:Float64Array,at:number)=>{
    const dry=pcm[at]!;
    return dry+(lowGain ? lowGain*lowPass(pcm,at,bass,BASS_RADIUS):0)
      +(highGain ? highGain*(dry-lowPass(pcm,at,treble,TREBLE_RADIUS)):0)
      +(effects.enhanceSpeech ? -lowPass(pcm,at,rumble,SPEECH_RADIUS)
        +.26*(lowPass(pcm,at,presence,BASS_RADIUS)-lowPass(pcm,at,bass,BASS_RADIUS)):0);
  };
}

export function limitClipSample(value:number,ceiling:number):number {
  const magnitude=Math.abs(value), knee=ceiling*.75;
  if(magnitude<=knee)return value;
  const room=ceiling-knee;
  return Math.sign(value)*(knee+room*Math.tanh((magnitude-knee)/room));
}
