import {easeInOutCubic} from '../motion';
import type {KeyInterpolation} from './model';

export function isKeyInterpolation(value:unknown):value is KeyInterpolation {
  return value==='linear'||value==='hold'||value==='ease-in'||value==='ease-out'||value==='ease-in-out';
}

/** The interpolation belongs to the segment that starts at the point. */
export function interpolatedProgress(progress:number, interpolation:KeyInterpolation='linear'):number {
  switch(interpolation){
    case 'hold': return progress<1?0:1;
    case 'ease-in': return progress*progress;
    case 'ease-out': return progress*(2-progress);
    case 'ease-in-out': return easeInOutCubic(progress);
    default: return progress;
  }
}
