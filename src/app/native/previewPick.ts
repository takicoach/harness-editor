import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import {LINE_HIT_PX,type PreviewHitDisplaySnapshot,type PreviewHitItem} from '../../preview/native/hitMeasurement';
import {sampleVisualTransform} from '../../core/sequence/visualTransform';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';
import type {PreviewPoint} from './previewManipulation';
import {isEndpointShape,shapeHandlePoints,shapeHandleViewport} from './shapeHandles';
import {enterExitActive} from './previewScaleBox';
import type {TrackLocks} from './editing/trackLock';

/** 背景（本編）とみなす面積の割合（設計書 §3.5・§5 の固定値）。 */
export const BACKDROP_COVERAGE=.95;
/** endpoint は線・矢印・分度器（端点だけで操作し、箱として動かさない図形。設計書 §4.3）。 */
export interface PickCandidate {clipId:string;trackId:string;locked:boolean;endpoint?:boolean}

/** 端点の図形か（押した物の判定に使う）。 */
export const isEndpointClip=(clip:SequenceClip|undefined):boolean=>!!clip&&clip.content.kind==='shape'&&isEndpointShape(clip.content.data.kind);

/** 親の client 座標 → 合成の px。プレビューの外なら null。 */
export function compositionPoint(client:PreviewPoint,snapshot:PreviewHitDisplaySnapshot):PreviewPoint|null {
  const {left,top,width,height}=snapshot.viewport;
  if(!(width>0&&height>0)||client.x<left||client.y<top||client.x>left+width||client.y>top+height)return null;
  return {x:(client.x-left)*snapshot.resolution.width/width,y:(client.y-top)*snapshot.resolution.height/height};
}

/** 映像・画像を基本配置（visual.layout。位置キー・動き・登場退場を含めない）で置いた絵が画面の 95% 以上を覆うか。回転していれば背景にしない。 */
export function isBackdropClip(clip:SequenceClip,document:SequenceDocument,geometry:RenderedSceneGeometry|null):boolean {
  const content=clip.content;
  if(content.kind!=='video'&&content.kind!=='image')return false;
  const layout=clip.visual?.layout??DEFAULT_MAIN_LAYOUT,{width,height}=document.resolution;
  if(Math.abs(layout.rotation)>1e-6||!(layout.scale>0))return false;
  let fitted=(content.kind==='video'?geometry?.videos:geometry?.images)?.find(item=>item.clipId===clip.id)?.fittedSize;
  if(!fitted){
    const stream=document.assets.find(asset=>asset.id===content.assetId)?.streams.find(item=>item.kind==='video'&&item.width&&item.height);
    if(stream){const fit=Math.min(width/stream.width!,height/stream.height!);fitted={width:stream.width!*fit,height:stream.height!*fit};}
  }
  if(!fitted)return false;
  const w=fitted.width*layout.scale,h=fitted.height*layout.scale,cx=width/2+layout.position.x*width/2,cy=height/2+layout.position.y*height/2;
  const covered=Math.max(0,Math.min(width,cx+w/2)-Math.max(0,cx-w/2))*Math.max(0,Math.min(height,cy+h/2)-Math.max(0,cy-h/2));
  return covered>=BACKDROP_COVERAGE*width*height;
}

const segmentDistance=(p:PreviewPoint,a:PreviewPoint,b:PreviewPoint)=>{
  const dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy,t=length>0?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/length)):0;
  return Math.hypot(p.x-(a.x+t*dx),p.y-(a.y+t*dy));
};

function hits(item:PreviewHitItem,clip:SequenceClip,frame:number,point:PreviewPoint,reach:number,resolution:{width:number;height:number}):boolean {
  const content=clip.content;
  if(content.kind==='shape'&&isEndpointShape(content.data.kind)&&!enterExitActive(clip,frame)){
    const view=shapeHandleViewport({x:0,y:0,...resolution},sampleVisualTransform(clip,frame));
    if(view){
      const p=shapeHandlePoints(content.data,view),segments=content.data.kind==='angle'?[[p.p1,p.p2],[p.p1,p.p3]]:[[p.p1,p.p2]];
      return segments.some(([a,b])=>!!a&&!!b&&segmentDistance(point,a,b)<=reach);
    }
  }
  const r=item.hit;
  return point.x>=r.x&&point.x<=r.x+r.width&&point.y>=r.y&&point.y<=r.y+r.height;
}

/** その点の候補を手前 → 奥で返す（描画順の逆）。背景は外す。鍵の段の物は案内の判定に使うため locked で残す。 */
export function pickCandidates(input:{snapshot:PreviewHitDisplaySnapshot;document:SequenceDocument;geometry:RenderedSceneGeometry|null;frame:number;point:PreviewPoint;locks:TrackLocks}):PickCandidate[] {
  const {snapshot,document,point}=input,reach=LINE_HIT_PX*snapshot.resolution.width/snapshot.viewport.width,out:PickCandidate[]=[];
  for(const item of [...snapshot.items].reverse()){
    const clip=document.clips.find(value=>value.id===item.clipId);
    if(!clip||isBackdropClip(clip,document,input.geometry)||!hits(item,clip,input.frame,point,reach,document.resolution))continue;
    out.push({clipId:clip.id,trackId:clip.trackId,locked:input.locks.has(clip.trackId),...(isEndpointClip(clip)?{endpoint:true}:{})});
  }
  return out;
}

export interface PickModifiers {alt:boolean;shift:boolean;meta:boolean}
export type PickSelection={kind:'keep'}|{kind:'replace';ids:string[]}|{kind:'clear'};
export interface PickDecision {selection:PickSelection;drag:null|{snap:boolean};notice:string|null}
export const LOCKED_PICK_NOTICE='鍵のかかった段の物は選べません。';
export const AI_PICK_NOTICE='AI が編集している間は、動かす・大きさを変える操作は始めません。選ぶことはできます。';
export const AI_DRAFT_PICK_NOTICE='AI が編集している間は入力中の欄を確定できないため、選べません。欄の入力を終えてから選んでください。';
export const TRIAL_PICK_NOTICE='プロパティの試し表示中は、動かす・大きさを変える操作は始めません。';
export const PICK_DRAW_NOTICE='プレビューの更新を待てなかったため、選びませんでした。もう一度クリックしてください。';

const decide=(selection:PickSelection,drag:PickDecision['drag']=null,notice:string|null=null):PickDecision=>({selection,drag,notice});
const KEEP:PickSelection={kind:'keep'};

/** 設計書 §4.2 の表。candidates は押した点を、入力の確定・描画待ちの後の新しい箱で引き直した物（手前 → 奥）。 */
export function resolvePick(input:{candidates:PickCandidate[];selected:readonly string[];gesture:'click'|'drag';modifiers:PickModifiers;pressedClipId:string|null;insideSelectedFrame:boolean}):PickDecision {
  const {selected,gesture,modifiers}=input,open=input.candidates.filter(item=>!item.locked),front=open[0]?.clipId;
  const toggling=modifiers.shift||modifiers.meta;
  const toggle=(id:string):PickSelection=>({kind:'replace',ids:selected.includes(id)?selected.filter(value=>value!==id):[...selected,id]});
  const behind=():PickSelection=>{
    const index=open.findIndex(item=>selected.includes(item.clipId));
    return {kind:'replace',ids:[open[index<0?0:(index+1)%open.length]!.clipId]};
  };
  if(!front){
    if(input.candidates.length&&gesture==='click')return decide(KEEP,null,LOCKED_PICK_NOTICE);
    if(input.insideSelectedFrame&&gesture==='drag'&&!toggling)return decide(KEEP,{snap:!modifiers.alt});
    return decide(gesture==='click'&&!toggling&&!modifiers.alt&&!input.insideSelectedFrame?{kind:'clear'}:KEEP);
  }
  if(toggling)return decide(gesture==='click'?toggle(front):KEEP);
  if(gesture==='click'){
    if(modifiers.alt)return decide(behind());
    return decide(selected.includes(front)?KEEP:{kind:'replace',ids:[front]});
  }
  // 3px 以上動いた。端点の図形は箱として動かさない（設計書 §4.3）: 未選択なら選ぶだけ、選択中なら何もしない
  if(open[0]!.endpoint&&!input.insideSelectedFrame)return decide(selected.includes(front)?KEEP:{kind:'replace',ids:[front]});
  if(input.insideSelectedFrame||selected.includes(front))return decide(KEEP,{snap:!modifiers.alt});
  return decide({kind:'replace',ids:[front]},front===input.pressedClipId?{snap:!modifiers.alt}:null);
}

export type PickAdmission={select:false;notice:string|null}|{select:true;drag:boolean;notice:string|null};
/** 設計書 §4.2 の状態の表。AI の操作中に入力中の欄があると、選ぶ前の入力の確定が編集を送るので選ばない（裁定の持ち越し 1）。 */
export function pickAdmission(state:{saving:boolean;manipulationSaving:boolean;aiBusy:boolean;inspectorTrial:boolean;pendingDraft:boolean}):PickAdmission {
  if(state.saving||state.manipulationSaving)return {select:false,notice:null};
  if(state.aiBusy&&state.pendingDraft)return {select:false,notice:AI_DRAFT_PICK_NOTICE};
  if(state.aiBusy)return {select:true,drag:false,notice:AI_PICK_NOTICE};
  if(state.inspectorTrial)return {select:true,drag:false,notice:TRIAL_PICK_NOTICE};
  return {select:true,drag:true,notice:null};
}
