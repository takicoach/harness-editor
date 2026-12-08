import { SequenceError } from '../../core/sequence/errors';
import type { SequenceDocument } from '../../core/sequence/model';
import { parseSequenceValue } from '../../core/sequence/validate';

export type StoredSequenceDocument = SequenceDocument & { materialFolderParents?: Record<string,string> };

// Older editors preserve unknown document fields, but rebuild a renamed folder
// from its ID and name. Keep the parent IDs alongside the editable folder list.
export function documentForStorage(document: SequenceDocument): StoredSequenceDocument {
  const nested=document.materialFolders?.filter(folder=>folder.parentId!==undefined);
  return nested?.length?{...document,materialFolderParents:Object.fromEntries(nested.map(folder=>[folder.id,folder.parentId!]))}:document;
}

export function readStoredDocument(value: unknown): SequenceDocument {
  if(!value||typeof value!=='object'||!Object.hasOwn(value,'materialFolderParents'))return parseSequenceValue(value);
  const {materialFolderParents,...document}=value as StoredSequenceDocument;
  const invalid=()=>new SequenceError('INVALID_DOCUMENT','保存された素材フォルダの階層が不正です');
  if(!materialFolderParents||typeof materialFolderParents!=='object'||Array.isArray(materialFolderParents)
    ||!Array.isArray(document.materialFolders))throw invalid();
  const parents=new Map(Object.entries(materialFolderParents));
  const materialFolders=document.materialFolders.map(folder=>{
    const parentId=folder&&parents.get(folder.id);
    if(parentId===undefined)return folder;
    if(typeof parentId!=='string'||(folder.parentId!==undefined&&folder.parentId!==parentId))throw invalid();
    parents.delete(folder.id);
    return {...folder,parentId};
  });
  if(parents.size)throw invalid();
  return parseSequenceValue({...document,materialFolders});
}
