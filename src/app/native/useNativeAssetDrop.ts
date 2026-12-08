import {useEffect,useLayoutEffect,useRef,useState,type DragEvent,type RefObject} from 'react';

const ASSET_TYPE='application/x-harness-asset';
export const LIBRARY_TYPE='application/x-harness-library-item';
interface Point {x:number;y:number;trackId:string|null;library:boolean}
interface Options {
  scroller:RefObject<HTMLDivElement>;ownerKey:string;disabled:boolean;
  position(clientX:number,trackId:string|null):number;
  valid(assetId:string,trackId:string|null):boolean;
  drop(assetId:string,frame:number,trackId:string|null):void;
  /** Library cards; the placement builder judges track fit against the latest document. */
  dropLibrary?(key:string,frame:number,trackId:string|null):void;
}
/** HTML drag events do not share the captured-pointer lifecycle of clip editing. */
export function useNativeAssetDrop(options:Options){
  const live=useRef(options);live.current=options;
  const previous=useRef({ownerKey:options.ownerKey,disabled:options.disabled});
  const point=useRef<Point|null>(null),retired=useRef(false),mounted=useRef(true);
  const libraryKey=useRef<string|null>(null),assetKey=useRef<string|null>(null);
  const [previewLibraryKey,setPreviewLibraryKey]=useState<string|null|undefined>(undefined);
  const [previewAssetId,setPreviewAssetId]=useState<string|null|undefined>(undefined);
  const [preview,setPreview]=useState<{frame:number;trackId:string|null}|null>(null);
  const accepts=(types:readonly string[])=>types.includes(ASSET_TYPE)||(!!live.current.dropLibrary&&types.includes(LIBRARY_TYPE));
  const leave=()=>{point.current=null;setPreview(null);setPreviewLibraryKey(undefined);setPreviewAssetId(undefined);};
  const cancel=()=>{retired.current=true;libraryKey.current=null;assetKey.current=null;leave();};
  const refresh=()=>{
    const current=point.current;if(!mounted.current||!current)return;
    const frame=live.current.position(current.x,current.trackId);
    setPreviewLibraryKey(current.library?libraryKey.current:undefined);
    setPreviewAssetId(current.library?undefined:assetKey.current);
    setPreview(old=>old?.frame===frame&&old.trackId===current.trackId?old:{frame,trackId:current.trackId});
  };
  useLayoutEffect(()=>{
    const old=previous.current;previous.current={ownerKey:options.ownerKey,disabled:options.disabled};
    if(old.ownerKey!==options.ownerKey||old.disabled!==options.disabled)cancel();
  },[options.ownerKey,options.disabled]);
  useLayoutEffect(()=>{
    const element=options.scroller.current;if(!element||!preview)return;
    const value=element.style.getPropertyValue('overflow-x'),priority=element.style.getPropertyPriority('overflow-x');
    element.style.setProperty('overflow-x','hidden');
    return()=>{if(value)element.style.setProperty('overflow-x',value,priority);else element.style.removeProperty('overflow-x');};
  },[!!preview,options.scroller]);
  useEffect(()=>{
    mounted.current=true;
    const start=(event:globalThis.DragEvent)=>{
      // dragover では getData が保護されるため、同じ画面の dragstart で読む。新しいドラッグに古い key を持ち越さない。
      libraryKey.current=null;assetKey.current=null;
      if(event.dataTransfer&&accepts(event.dataTransfer.types)){
        retired.current=false;
        if(event.dataTransfer.types.includes(ASSET_TYPE))assetKey.current=event.dataTransfer.getData?.(ASSET_TYPE)||null;
        if(!event.dataTransfer.types.includes(ASSET_TYPE)&&event.dataTransfer.types.includes(LIBRARY_TYPE))libraryKey.current=event.dataTransfer.getData?.(LIBRARY_TYPE)||null;
      }
    };
    const end=()=>{libraryKey.current=null;assetKey.current=null;leave();retired.current=false;};
    const outside=(event:globalThis.DragEvent)=>{
      const current=point.current,scroller=live.current.scroller.current;
      if(!current||!scroller)return;
      const target=event.target;
      const inside=target instanceof Element && scroller.contains(target) &&
        (current.trackId===null || !!target.closest('[data-native-track]'));
      if(!inside)leave();
    };
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape')cancel();};
    window.addEventListener('dragstart',start);window.addEventListener('dragend',end);window.addEventListener('drop',end);
    window.addEventListener('dragover',outside);window.addEventListener('keydown',key,true);window.addEventListener('blur',cancel);
    return()=>{mounted.current=false;point.current=null;libraryKey.current=null;assetKey.current=null;window.removeEventListener('dragstart',start);window.removeEventListener('dragend',end);window.removeEventListener('drop',end);window.removeEventListener('dragover',outside);window.removeEventListener('keydown',key,true);window.removeEventListener('blur',cancel);};
  },[]);
  return {
    preview,refresh,cancel,
    /** undefined は媒体、null は種類が素材置場でも key が未捕捉（外部からのドラッグなど）。 */
    previewLibraryKey,
    /** 媒体のドラッグで dragstart に捕捉した素材 id。未捕捉（外部からのドラッグなど）は null、素材置場のドラッグは undefined。 */
    previewAssetId,
    pointer:()=>point.current?{x:point.current.x,y:point.current.y,moved:true}:null,
    over(event:DragEvent,trackId:string|null){
      if(!mounted.current||live.current.disabled||retired.current||!accepts(event.dataTransfer.types))return;
      event.preventDefault();event.dataTransfer.dropEffect='copy';
      point.current={x:event.clientX,y:event.clientY,trackId,library:!event.dataTransfer.types.includes(ASSET_TYPE)};refresh();
    },
    leave(event:DragEvent){if(!(event.relatedTarget instanceof Node)||!live.current.scroller.current?.contains(event.relatedTarget))leave();},
    drop(event:DragEvent,trackId:string|null){
      if(!mounted.current||!accepts(event.dataTransfer.types))return;
      event.preventDefault();
      if(!event.dataTransfer.types.includes(ASSET_TYPE)){
        const key=event.dataTransfer.getData(LIBRARY_TYPE),allowed=!!point.current&&!retired.current&&!live.current.disabled;
        const frame=allowed?live.current.position(event.clientX,trackId):0;
        libraryKey.current=null;assetKey.current=null;leave();retired.current=true;
        if(allowed)live.current.dropLibrary?.(key,frame,trackId);
        return;
      }
      const assetId=event.dataTransfer.getData(ASSET_TYPE);
      const allowed=!!point.current&&!retired.current&&!live.current.disabled&&live.current.valid(assetId,trackId);
      const frame=allowed?live.current.position(event.clientX,trackId):0;
      libraryKey.current=null;assetKey.current=null;leave();retired.current=true;
      if(allowed)live.current.drop(assetId,frame,trackId);
    },
  };
}
