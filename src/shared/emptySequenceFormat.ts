export const EMPTY_SEQUENCE_SIZES=[
  {width:1280,height:720},{width:1920,height:1080},{width:1080,height:1920},{width:3840,height:2160},
] as const;
export const EMPTY_SEQUENCE_RATES=[
  {label:'23.976',num:24000,den:1001},{label:'24',num:24,den:1},{label:'25',num:25,den:1},
  {label:'29.97',num:30000,den:1001},{label:'30',num:30,den:1},{label:'50',num:50,den:1},
  {label:'59.94',num:60000,den:1001},{label:'60',num:60,den:1},
] as const;
export interface EmptySequenceChoice { size:string; rate:string }
export interface EmptySequenceFormat { resolution:{width:number;height:number}; fps:{num:number;den:number} }

export function emptySequenceFormat(size:string|null,rate:string|null):EmptySequenceFormat|null {
  const resolution=EMPTY_SEQUENCE_SIZES.find(item=>`${item.width}x${item.height}`===size);
  const fps=EMPTY_SEQUENCE_RATES.find(item=>item.label===rate);
  return resolution&&fps?{resolution:{...resolution},fps:{num:fps.num,den:fps.den}}:null;
}
