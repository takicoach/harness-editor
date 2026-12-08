export interface ChromaKey {color:string;tolerance:number;feather:number}
export const DEFAULT_CHROMA_KEY:Readonly<ChromaKey>={color:'#00ff00',tolerance:16,feather:10};

export function isChromaKey(value:unknown):value is ChromaKey {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const {color,tolerance,feather}=value as Partial<ChromaKey>;
  const percent=(amount:unknown)=>typeof amount==='number'&&Number.isFinite(amount)&&amount>=0&&amount<=100;
  return typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color)&&percent(tolerance)&&percent(feather);
}
