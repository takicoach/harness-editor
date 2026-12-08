export const SCOPES_COLUMNS=128;
export const SCOPES_LEVELS=64;
export interface FrameScopes {
  waveform:Uint32Array;
  histogram:readonly [Uint32Array,Uint32Array,Uint32Array];
}

/** Luminance waveform by image column, plus three independent RGB distributions. */
export function frameScopes(rgba:Uint8ClampedArray,width:number,height:number):FrameScopes {
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||rgba.length!==width*height*4) {
    throw new Error('スコープの画素を読み取れません');
  }
  const waveform=new Uint32Array(SCOPES_COLUMNS*SCOPES_LEVELS);
  const histogram=[new Uint32Array(SCOPES_LEVELS),new Uint32Array(SCOPES_LEVELS),new Uint32Array(SCOPES_LEVELS)] as const;
  const level=(value:number)=>Math.round(value*(SCOPES_LEVELS-1)/255);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const px=(y*width+x)*4, alpha=rgba[px+3]!/255;
    const red=rgba[px]!*alpha,green=rgba[px+1]!*alpha,blue=rgba[px+2]!*alpha;
    const column=Math.floor(x*SCOPES_COLUMNS/width);
    waveform[column*SCOPES_LEVELS+level(.2126*red+.7152*green+.0722*blue)]!++;
    histogram[0][level(red)]!++;histogram[1][level(green)]!++;histogram[2][level(blue)]!++;
  }
  return {waveform,histogram};
}
