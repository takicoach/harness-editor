import type {SequenceAsset,SequenceDocument} from '../../core/sequence/model';
import {legacyStaticFileUses} from '../../core/sequence/assetReferences';
import {timeNumber} from '../../core/sequence/time';

export const MATERIAL_COLUMNS=['name','duration','size','fps','type','usage'] as const;
export const MATERIAL_DETAIL_COLUMNS=['name','duration','fps','usage'] as const;
export type MaterialColumn=typeof MATERIAL_COLUMNS[number];
export type MaterialType='video'|'audio'|'image'|'lut';
export type MaterialSize=readonly [width:number,height:number];
export type MaterialSort={column:MaterialColumn;direction:'asc'|'desc'};
export const MATERIAL_TYPE_LABELS:Record<MaterialType,string>={video:'映像',audio:'音声',image:'画像',lut:'LUT'};
export const MATERIAL_COLUMN_LABELS:Record<MaterialColumn,string>={name:'名前',duration:'長さ',size:'大きさ',fps:'fps',type:'種類',usage:'使用回数'};

export function materialTimelineUses(document:SequenceDocument){
  const counts=new Map<string,number>();
  const add=(assetId:string)=>counts.set(assetId,(counts.get(assetId)??0)+1);
  for(const {content,visual} of document.clips){
    if(content.kind==='video'||content.kind==='audio'||content.kind==='image')add(content.assetId);
    if(visual?.lut)add(visual.lut.assetId);
  }
  if(document.rendering?.staticFiles){
    const live=new Set(document.clips.map(clip=>clip.id));
    for(const assetId of new Set(Object.values(document.rendering.staticFiles)))
      for(const use of legacyStaticFileUses(document,assetId))if(live.has(use.clip.id))add(assetId);
  }
  return counts;
}

export function materialListRow(asset:SequenceAsset,usage:number,imageSize?:MaterialSize){
  const video=asset.streams.find(stream=>stream.kind==='video');
  const audio=asset.streams.find(stream=>stream.kind==='audio');
  const stream=video??audio;
  const type:MaterialType=asset.kind==='lut'?'lut':asset.kind==='image'?'image':video?'video':'audio';
  let size:MaterialSize|null=imageSize??null;
  if(video?.width&&video.height){
    size=Math.abs(video.rotation??0)%180===90?[video.height,video.width]:[video.width,video.height];
  }
  const codec=video?.codec?.trim().toLowerCase();
  const parts=type==='lut'?['LUT']:
    type==='audio'?[audio?.sampleRate ? `${audio.sampleRate/1000} kHz` : '',
      audio?.channels===1?'モノラル':audio?.channels===2?'ステレオ':audio?.channels?`${audio.channels} ch`:'']:
    [size?.join(' × '),codec==='h264'?'H.264':codec==='prores'?'ProRes':codec?.toUpperCase()];
  return {asset,type,size,usage,duration:stream?timeNumber(stream.duration):null,fps:video?.frameRate?timeNumber(video.frameRate):null,
    specification:parts.filter(Boolean).join(' ')||'—'};
}
export type MaterialListRow=ReturnType<typeof materialListRow>;
const collator=new Intl.Collator('ja',{numeric:true,sensitivity:'base'});
const searchName=(value:string)=>value.normalize('NFKC').toLocaleLowerCase('ja');

export function filterMaterialRows(rows:readonly MaterialListRow[],query:string,type:MaterialType|'',sort:MaterialSort|null){
  const words=searchName(query).trim().split(/\s+/).filter(Boolean);
  const found=rows.filter(row=>(!type||row.type===type)&&words.every(word=>searchName(row.asset.name).includes(word)));
  if(!sort)return found;
  const value=(row:MaterialListRow):number|string|null=>{
    switch(sort.column){
      case 'name':return row.asset.name;
      case 'type':return MATERIAL_TYPE_LABELS[row.type];
      case 'size':return row.size?row.size[0]*row.size[1]:null;
      default:return row[sort.column];
    }
  };
  return found.sort((a,b)=>{
    const left=value(a),right=value(b);
    if(left===null||right===null)return Number(left===null)-Number(right===null);
    const order=typeof left==='number'&&typeof right==='number'?left-right:collator.compare(String(left),String(right));
    return sort.direction==='asc'?order:-order;
  });
}

export function moveMaterialColumn(columns:readonly MaterialColumn[],column:MaterialColumn,offset:-1|1){
  const index=columns.indexOf(column),destination=index+offset;
  if(index<0||destination<0||destination>=columns.length)return columns;
  const updated=[...columns];
  updated.splice(index,1);
  updated.splice(destination,0,column);
  return updated;
}
