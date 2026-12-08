import type {KeyInterpolation} from '../../../core/sequence/model';
import type {NativeContextMenuItem} from '../NativeContextMenu';

const choices=[
  ['linear','直線'],['hold','保持'],['ease-in','ゆっくり開始'],['ease-out','ゆっくり終了'],['ease-in-out','ゆっくり開始・終了'],
] as const;

export function keyframeInterpolationMenu(current:KeyInterpolation, change:(value:KeyInterpolation)=>void, disabled=false):NativeContextMenuItem[]{
  return choices.map(([value,label])=>({label,radio:true,checked:current===value,disabled,run:()=>change(value)}));
}
