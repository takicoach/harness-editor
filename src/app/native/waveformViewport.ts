export interface WaveformViewport { startFrame:number; frameCount:number; left:number; width:number; bins:number;
  /** タイル（timelineTiles.ts）で取る時: 1 枚のコマ数・分割数と、覆うタイルの番号。startFrame は first のタイルの頭、bins は canvas の列の数。 */
  tiles?:{frames:number;bins:number;first:number;last:number} }

/** The sticky track labels cover the first `labelWidth` px of the scroll viewport (132 Harness, 204 the optional layouts). */
export function waveformViewport(start:number,duration:number,pixels:number,scrollLeft:number,viewportWidth:number,labelWidth:number):WaveformViewport|null {
  if(![start,duration,pixels,scrollLeft,viewportWidth,labelWidth].every(Number.isFinite)||duration<=0||pixels<=0||viewportWidth<=labelWidth)return null;
  const from=Math.max(0,Math.floor((scrollLeft-start*pixels)/pixels));
  const to=Math.min(duration,Math.ceil((scrollLeft+viewportWidth-labelWidth-start*pixels)/pixels));
  if(to<=from)return null;
  const width=(to-from)*pixels;
  return {startFrame:from,frameCount:to-from,left:from*pixels,width,bins:Math.max(1,Math.min(2400,Math.ceil(width)))};
}
