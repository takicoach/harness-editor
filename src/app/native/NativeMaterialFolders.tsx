import {useMemo,useState,type ReactNode} from 'react';
import type {MaterialFolderChange} from '../../core/sequence/commands';
import {MAX_MATERIAL_FOLDERS,MAX_MATERIAL_FOLDER_NAME,normalizeMaterialFolderName,type MaterialFolder,type SequenceAsset} from '../../core/sequence/model';

export function NativeMaterialFolders({folders,assets,selected,icons,disabled,filtering,columns,luts,empty,renderAsset,onSave,onMove}: {
  folders:readonly MaterialFolder[];
  assets:readonly SequenceAsset[];
  selected?:SequenceAsset;
  icons:boolean;
  disabled:boolean;
  filtering?:boolean;
  columns?:ReactNode;
  luts?:ReactNode;
  empty:ReactNode;
  renderAsset(asset:SequenceAsset):ReactNode;
  onSave(id:string|undefined,change:MaterialFolderChange):Promise<boolean>;
  onMove(assetId:string,folderId:string|null):void;
}) {
  const [draft,setDraft]=useState<{original?:MaterialFolder;name:string;parentId:string|null}|null>(null);
  const [pending,setPending]=useState(false);
  const {children,locations}=useMemo(()=>{
    const children=new Map<string|null,MaterialFolder[]>();
    const locations:{folder:MaterialFolder;path:string;ancestors:readonly string[]}[]=[];
    for(const folder of folders){
      const parent=folder.parentId??null;
      const siblings=children.get(parent)??[];
      siblings.push(folder);
      children.set(parent,siblings);
    }
    function collect(parent:string|null,path:readonly string[],ancestors:readonly string[]){
      for(const folder of children.get(parent)??[]){
        const nextPath=[...path,/[\/"]/.test(folder.name)?JSON.stringify(folder.name):folder.name];
        locations.push({folder,path:nextPath.join(' / '),ancestors});
        collect(folder.id,nextPath,[...ancestors,folder.id]);
      }
    }
    collect(null,[],[]);
    return {children,locations};
  },[folders]);
  const partition=useMemo(()=>{
    if(filtering||!folders.length)return null;
    const contained=new Map<string,SequenceAsset[]>();
    const root:SequenceAsset[]=[];
    for(const asset of assets) {
      if (!asset.materialFolderId) {root.push(asset);continue;}
      const items=contained.get(asset.materialFolderId)??[];
      items.push(asset);
      contained.set(asset.materialFolderId,items);
    }
    return {contained,root};
  },[assets,filtering,folders.length]);
  const movable=selected&&(selected.kind==='media'||selected.kind==='image')?selected:undefined;
  function renderFolder(folder:MaterialFolder,depth=0):ReactNode{
    const items=partition?.contained.get(folder.id)??[];
    const indent=!icons&&columns&&depth>0?{paddingInlineStart:`calc(var(--sp-1,4px) + ${depth*8}px)`}:undefined;
    return <details key={folder.id} className="native-material-folder" open>
      <summary style={indent}>{folder.name} <small>{items.length}</small></summary>
      <div className="native-material-folder-items" role="group" aria-label={folder.name}>
        <button type="button" className="btn-ghost" disabled={disabled||pending}
          onClick={()=>setDraft({original:folder,name:folder.name,parentId:folder.parentId??null})}
          aria-label={folder.name+'の名前・親フォルダを変更'}>名前・親フォルダを変更</button>
        {children.get(folder.id)?.map(child=>renderFolder(child,depth+1))}
        {items.map(renderAsset)}
      </div>
    </details>;
  }
  return <>
    <div className="native-material-folder-bar">
      <button type="button" data-native-create-folder disabled={disabled||pending||folders.length>=MAX_MATERIAL_FOLDERS}
        onClick={()=>setDraft({name:'',parentId:null})}>フォルダを作る</button>
      {movable&&folders.length>0&&<select aria-label="選んだ素材のフォルダ" value={movable.materialFolderId??''} disabled={disabled||pending}
        onChange={event=>onMove(movable.id,event.currentTarget.value||null)}>
        <option value="">フォルダなし</option>
        {locations.map(({folder,path})=><option key={folder.id} value={folder.id}>{path}</option>)}
      </select>}
      {draft&&<form onSubmit={event=>{
        event.preventDefault();
        if (disabled||pending||!draft.name.trim()) return;
        const {original,parentId}=draft;
        const name=normalizeMaterialFolderName(draft.name);
        const change:MaterialFolderChange=original?{
          ...(name!==normalizeMaterialFolderName(original.name)?{name,expectedName:original.name}:{}),
          ...(parentId!==(original.parentId??null)?{parentId,expectedParentId:original.parentId??null}:{}),
        }:{name,parentId};
        if(change.name===undefined&&change.parentId===undefined){setDraft(null);return;}
        setPending(true);
        void onSave(original?.id,change).then(ok=>{if(ok)setDraft(null);}).finally(()=>setPending(false));
      }}>
        <input key={draft.original?.id??'new'} type="text" autoFocus maxLength={MAX_MATERIAL_FOLDER_NAME} aria-label="フォルダ名"
          placeholder="フォルダ名" value={draft.name} disabled={pending||disabled}
          onChange={event=>setDraft({...draft,name:event.currentTarget.value})}/>
        {folders.length>0&&<select aria-label="親フォルダ" value={draft.parentId??''} disabled={pending||disabled}
          onChange={event=>setDraft({...draft,parentId:event.currentTarget.value||null})}>
          <option value="">一番上に置く</option>
          {locations.filter(({folder,ancestors})=>!draft.original||(folder.id!==draft.original.id&&!ancestors.includes(draft.original.id)))
            .map(({folder,path})=><option key={folder.id} value={folder.id}>{path}</option>)}
        </select>}
        <button type="submit" disabled={pending||disabled||!draft.name.trim()}>確定</button>
        <button type="button" disabled={pending} onClick={()=>setDraft(null)}>取り消す</button>
      </form>}
    </div>
    <div className="native-asset-list" data-asset-view={icons?'icons':columns?'details':undefined}>
      {columns}
      {!assets.length&&!luts&&(filtering||!folders.length)&&empty}
      {!filtering&&children.get(null)?.map(folder=>renderFolder(folder))}
      {(partition?.root??assets).map(renderAsset)}
      {luts}
    </div>
  </>;
}
