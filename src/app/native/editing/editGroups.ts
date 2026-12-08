import type { SequenceCommand } from '../../../core/sequence/commands';
import type { SequenceClip, SequenceDocument } from '../../../core/sequence/model';

export function ungroupAfterOverwrite(doc:SequenceDocument,removed:readonly string[],locks:ReadonlySet<string>):SequenceCommand[]{
  const deleted=new Set(removed),affected=new Set(doc.clips.filter(clip=>deleted.has(clip.id)).flatMap(clip=>clip.editGroupId??[]));
  const survivors=new Map<string,typeof doc.clips>();
  for(const clip of doc.clips){
    if(!clip.editGroupId||deleted.has(clip.id)||!affected.has(clip.editGroupId))continue;
    const group=survivors.get(clip.editGroupId)??[];
    group.push(clip);survivors.set(clip.editGroupId,group);
  }
  return [...survivors.values()].flatMap((group):SequenceCommand[]=>{
    if(group.length!==1)return [];
    const remaining=group[0]!;
    if(locks.has(remaining.trackId))return [];
    return [{type:'update-clip',clipId:remaining.id,patch:{editGroupId:null}}];
  });
}
/** A compound clip reuses the existing group membership and survives legacy readers. */
const COMPOUND_GROUP_PREFIX='compound:';
export const isCompoundGroupId=(groupId:string|undefined):boolean => groupId?.startsWith(COMPOUND_GROUP_PREFIX)??false;
export const compoundGroupId=(id:string):string => COMPOUND_GROUP_PREFIX+id;

export function compoundMembers(document:SequenceDocument, selected:readonly SequenceClip[]):SequenceClip[] {
  const groupId=selected[0]?.editGroupId;
  if(!isCompoundGroupId(groupId)||!selected.every(clip=>clip.editGroupId===groupId))return [];
  const members=document.clips.filter(clip=>clip.editGroupId===groupId);
  return members.length>1?members:[];
}
