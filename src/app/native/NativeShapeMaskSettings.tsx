import {useCallback,useContext,useRef,useState} from 'react';
import type {ClipVisual,VisualMask} from '../../core/sequence/model';
import {activeVisualMasks,isMaskInverted,MAX_MASK_FEATHER,MAX_VISUAL_MASKS,setVisualMasks} from '../../core/sequence/visualMask';
import {CheckField,InspectorDraftContext,NumberField} from './NativeInspectorFields';
import type {ChangeVisual} from './inspectorIntents';

const geometry=[
  ['x','左（%）'],['y','上（%）'],['width','幅（%）'],['height','高さ（%）'],
] as const;
type GeometryKey=typeof geometry[number][0];

function geometryLimit(mask:VisualMask,key:GeometryKey):number {
  const paired={x:'width',y:'height',width:'x',height:'y'} as const;
  return 1-mask[paired[key]];
}

function sameMask(a:VisualMask,b:VisualMask):boolean {
  return a.kind===b.kind&&a.feather===b.feather&&geometry.every(([key])=>a[key]===b[key]);
}

export function NativeShapeMaskSettings({visual,changeVisual,externalChange=false,onDiscardDraft}:{visual:ClipVisual;changeVisual:ChangeVisual;externalChange?:boolean;onDiscardDraft?:()=>void}){
  const [index,setIndex]=useState(0);
  const [pending,setPending]=useState(false), inFlight=useRef(false);
  const [draftVersion,setDraftVersion]=useState(0),[hasDraft,setHasDraft]=useState(false);
  const numericDrafts=useRef(new Set<string>()), reportDraft=useContext(InspectorDraftContext);
  const reportNumericDraft=useCallback((id:string,dirty:boolean)=>{
    if(dirty)numericDrafts.current.add(id);else numericDrafts.current.delete(id);
    setHasDraft(numericDrafts.current.size>0);
    reportDraft?.(id,dirty);
  },[reportDraft]);
  const unavailable=pending||externalChange;
  const masks=activeVisualMasks(visual);
  const selected=Math.min(index,masks.length-1), mask=masks[selected];
  if(!mask)return null;
  const apply=async(change:(current:ClipVisual,list:VisualMask[])=>void,after?:()=>void)=>{
    if(inFlight.current||externalChange)return false;
    inFlight.current=true;
    setPending(true);
    try{
      const ok=await changeVisual(current=>{
        const list=activeVisualMasks(current);
        if(list.length!==masks.length||!list.every((shape,i)=>sameMask(shape,masks[i]!)))
          throw new Error('切り抜く形が変わりました。最新の形を選び直してください。');
        change(current,list);
      });
      if(ok)after?.();
      return ok;
    }finally{
      inFlight.current=false;
      setPending(false);
    }
  };
  const edit=(change:(mask:VisualMask)=>void)=>apply((current,list)=>{
    const target=list[selected];
    if(!target)throw new Error('切り抜く形が変わりました。');
    list[selected]={...target};
    change(list[selected]!);
    setVisualMasks(current,list);
  });
  const add=(kind:VisualMask['kind'])=>apply((current,list)=>{
    if(!list.length||list.length>=MAX_VISUAL_MASKS)throw new Error('切り抜く形の数が変わりました。');
    setVisualMasks(current,[...list,{kind,x:.1,y:.1,width:.25,height:.25,feather:0}]);
  },()=>setIndex(masks.length));
  const remove=()=>apply((current,list)=>{
    if(!list[selected])throw new Error('切り抜く形が変わりました。');
    list.splice(selected,1);
    setVisualMasks(current,list);
  },()=>setIndex(Math.max(0,selected-1)));
  const adjust=(key:GeometryKey,value:number)=>edit(shape=>{
    shape[key]=Math.min(value/100,geometryLimit(shape,key));
  });
  return <section data-setting="shape-mask"><h3>形の切り抜き</h3>
    {pending&&<p className="native-subtle" role="status">切り抜きを保存中…</p>}
    {externalChange&&hasDraft&&<div className="native-subtle">
      <p role="status">外部変更があるため、切り抜きの入力を確定できません。</p>
      <button type="button" onClick={()=>{setDraftVersion(version=>version+1);onDiscardDraft?.();}}>切り抜きの入力を取り消す</button>
    </div>}
    {masks.length>1&&<label className="native-property"><span>編集する形</span>
      <select aria-label="編集する形" value={selected} disabled={unavailable} onChange={event=>setIndex(Number(event.target.value))}>
        {masks.map((shape,i)=><option key={i} value={i}>{i+1} {shape.kind==='rect'?'長方形':'楕円'}</option>)}
      </select>
    </label>}
    <InspectorDraftContext.Provider value={reportNumericDraft}><div key={`${selected}:${draftVersion}`}>
      {masks.length>1&&geometry.map(([key,label])=><NumberField key={key} label={label} value={mask[key]*100} readOnly={unavailable}
        min={key==='width'||key==='height'?Math.min(.1,mask[key]*100):0}
        max={geometryLimit(mask,key)*100} step={.1} onCommit={value=>adjust(key,value)}/>)}
      <NumberField label="縁のぼかし（px）" value={mask.feather} min={0} max={MAX_MASK_FEATHER} step={1} readOnly={unavailable}
        onCommit={feather=>edit(shape=>{shape.feather=feather;})}/>
    </div></InspectorDraftContext.Provider>
    <button type="button" disabled={unavailable||masks.length>=MAX_VISUAL_MASKS} onClick={()=>void add('rect')}>長方形を追加</button>
    <button type="button" disabled={unavailable||masks.length>=MAX_VISUAL_MASKS} onClick={()=>void add('ellipse')}>楕円を追加</button>
    <CheckField label="切り抜きを反転" value={isMaskInverted(visual)} readOnly={unavailable} onCommit={inverted=>apply(current=>{
      if(inverted&&current.mask)current.maskInverted={...current.mask};
      else delete current.maskInverted;
    })}/>
    {masks.length>1&&<p className="native-subtle">形を結合してから全体を反転します。モニターで描くと最初の形を置き換えます。</p>}
    <button type="button" disabled={unavailable} onClick={()=>void remove()}>{masks.length>1?'選んだ形を外す':'切り抜きを外す'}</button>
  </section>;
}
