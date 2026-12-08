export const RAMP_FILTER_RADIUS = 96;
const PHASES = 32, BANDS = 128;
const kernels = new Map<number,Float32Array>();

/** Windowed sinc on the raw audio clock, with a cutoff below the output Nyquist limit. */
export function rampLowpassWeights(speed:number, fraction:number):Float32Array {
  const band=Math.max(1,Math.floor(.82*BANDS/speed));
  const phase=Math.min(PHASES-1,Math.round(fraction*PHASES));
  const key=band*PHASES+phase;
  const known=kernels.get(key);
  if(known)return known;
  const cutoff=band/BANDS,radius=Math.min(RAMP_FILTER_RADIUS,Math.max(24,Math.ceil(768/band)));
  const weights=new Float32Array(radius*2+1);
  let total=0;
  for(let i=-radius;i<=radius;i++){
    const x=i-phase/PHASES;
    if(Math.abs(x)>=radius)continue;
    const sinc=x===0?cutoff:Math.sin(Math.PI*cutoff*x)/(Math.PI*x);
    const weight=sinc*(.5+.5*Math.cos(Math.PI*x/radius));
    weights[i+radius]=weight;
    total+=weight;
  }
  for(let i=0;i<weights.length;i++)weights[i]!/=total;
  kernels.set(key,weights);
  return weights;
}
