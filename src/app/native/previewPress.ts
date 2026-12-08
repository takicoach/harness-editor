import type {PreviewPoint} from './previewManipulation';
import type {PickModifiers} from './previewPick';

/** 「動いた」の閾値（画面の px。設計書 §4.2・§5 の固定値）。 */
export const PRESS_MOVE_THRESHOLD_PX=3;
export interface PressState {pointerId:number;start:PreviewPoint;last:PreviewPoint;modifiers:PickModifiers;
  /** 一度でも 3px に届いたか。開始点へ戻してもクリックには戻らない。 */
  moved:boolean;
  /** 枠操作のドラッグを始めたか（取消の判定に使う）。 */
  dragStarted:boolean;
  /** 押した点が選択中の枠（操作の箱）の中だったか。 */
  insideSelectedFrame:boolean;
  /** 押した時点の確定の描画で、押した点の一番手前だった候補。読めなかった時は null。 */
  pressedClipId:string|null}

export const modifiersOf=(event:{altKey:boolean;shiftKey:boolean;metaKey:boolean}):PickModifiers=>({alt:event.altKey,shift:event.shiftKey,meta:event.metaKey});
export function beginPress(input:{pointerId:number;point:PreviewPoint;modifiers:PickModifiers;insideSelectedFrame:boolean;pressedClipId:string|null}):PressState {
  return {pointerId:input.pointerId,start:input.point,last:input.point,modifiers:input.modifiers,moved:false,dragStarted:false,insideSelectedFrame:input.insideSelectedFrame,pressedClipId:input.pressedClipId};
}
export function movePress(state:PressState,pointerId:number,point:PreviewPoint):{state:PressState;crossed:boolean}|null {
  if(pointerId!==state.pointerId)return null;
  const reached=Math.hypot(point.x-state.start.x,point.y-state.start.y)>=PRESS_MOVE_THRESHOLD_PX;
  return {state:{...state,last:point,moved:state.moved||reached},crossed:!state.moved&&reached};
}
export function endPress(state:PressState,pointerId:number,point:PreviewPoint,modifiers:PickModifiers):{state:PressState;gesture:'click'|'drag'}|null {
  const moved=movePress(state,pointerId,point);if(!moved)return null;
  return {state:{...moved.state,modifiers},gesture:moved.state.moved?'drag':'click'};
}
export const startDrag=(state:PressState):PressState=>({...state,dragStarted:true});
/** pointercancel・捕捉が外れた・ウィンドウが前面でなくなった時。 */
export const abortPress=(state:PressState):'ignore'|'cancel-drag'=>state.dragStarted?'cancel-drag':'ignore';
