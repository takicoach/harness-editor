export interface ClipAudioEffects {
  eq?: {bassDb:number;trebleDb:number};
  ceilingDb?: number;
  normalizationDb?: number;
  enhanceSpeech?: true;
  treatmentRole?: ClipAudioRole;
}

export const NORMALIZATION_MIN_DB=-80, NORMALIZATION_MAX_DB=24;
export const ROLE_TARGET_LUFS={speech:-16,music:-23,effect:-20} as const;
export type ClipAudioRole=keyof typeof ROLE_TARGET_LUFS;

export const CLIP_EQ_LIMIT_DB=18;
export const CLIP_LIMITER_MIN_DB=-36;
export const DEFAULT_CLIP_LIMITER_DB=-6;

export function hasClipAudioEffects(effects:ClipAudioEffects|undefined):boolean {
  return effects?.normalizationDb!==undefined||effects?.enhanceSpeech===true||effects?.ceilingDb!==undefined||!!(effects?.eq&&(effects.eq.bassDb!==0||effects.eq.trebleDb!==0));
}

export function isClipAudioEffects(value:unknown): value is ClipAudioEffects {
  if (value===null||typeof value!=='object'||Array.isArray(value))return false;
  const {eq,ceilingDb,enhanceSpeech,normalizationDb,treatmentRole}=value as ClipAudioEffects;
  const bounded=(number:unknown,min:number,max:number)=>typeof number==='number'&&Number.isFinite(number)&&number>=min&&number<=max;
  return (eq===undefined||(eq!==null&&typeof eq==='object'&&!Array.isArray(eq)
    && bounded(eq.bassDb,-CLIP_EQ_LIMIT_DB,CLIP_EQ_LIMIT_DB)&&bounded(eq.trebleDb,-CLIP_EQ_LIMIT_DB,CLIP_EQ_LIMIT_DB)))
    && (ceilingDb===undefined||bounded(ceilingDb,CLIP_LIMITER_MIN_DB,0))
    && (normalizationDb===undefined||bounded(normalizationDb,NORMALIZATION_MIN_DB,NORMALIZATION_MAX_DB))
    && (enhanceSpeech===undefined||enhanceSpeech===true)
    && (treatmentRole===undefined||typeof treatmentRole==='string'&&Object.hasOwn(ROLE_TARGET_LUFS,treatmentRole));
}
