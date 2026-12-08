import {expect,it} from 'vitest';
import {fixture} from './fixtures';
import {applySequenceCommand} from './commands';
import {parseSequence,serializeSequence} from './validate';
import {scenePlanFor} from './scenePlan';

it('renames a folder and moves a material in and out without changing the scene',()=>{
  const before=fixture();
  expect(parseSequence(serializeSequence(before)).materialFolders).toBeUndefined();
  const created=applySequenceCommand(before,{type:'set-material-folder',folderId:'dailies',name:'撮影'});
  const included=applySequenceCommand(created,{type:'move-material-to-folder',assetId:'source',folderId:'dailies'});
  const renamed=applySequenceCommand(included,{type:'set-material-folder',folderId:'dailies',name:'映像素材'});
  const reopened=parseSequence(serializeSequence(renamed));
  expect(reopened.materialFolders).toEqual([{id:'dailies',name:'映像素材'}]);
  expect(reopened.assets.find(asset=>asset.id==='source')?.materialFolderId).toBe('dailies');
  expect(scenePlanFor(reopened).frame(0)).toEqual({...scenePlanFor(before).frame(0),revision:reopened.revision});
  const root=applySequenceCommand(reopened,{type:'move-material-to-folder',assetId:'source',folderId:null});
  expect(root.assets.find(asset=>asset.id==='source')?.materialFolderId).toBeUndefined();
});

it('rejects unknown folders and blank names',()=>{
  const before=fixture();
  expect(()=>applySequenceCommand(before,{type:'set-material-folder',folderId:'dailies',name:' '})).toThrow('フォルダ');
  expect(()=>applySequenceCommand(before,{type:'move-material-to-folder',assetId:'source',folderId:'missing'})).toThrow('フォルダ');
});

it('persists a hierarchy, preserves asset references and accepts identical names in different folders',()=>{
  const before=fixture();
  const a=applySequenceCommand(before,{type:'set-material-folder',folderId:'a',name:'撮影'});
  const b=applySequenceCommand(a,{type:'set-material-folder',folderId:'b',name:'素材'});
  const child=applySequenceCommand(b,{type:'set-material-folder',folderId:'child',name:'素材',parentId:'a'});
  const renamed=applySequenceCommand(child,{type:'set-material-folder',folderId:'child',name:'素材'});
  const moved=applySequenceCommand(renamed,{type:'move-material-to-folder',assetId:'source',folderId:'child'});
  const reopened=parseSequence(serializeSequence(moved));
  expect(reopened.materialFolders).toEqual([{id:'a',name:'撮影'},{id:'b',name:'素材'},{id:'child',name:'素材',parentId:'a'}]);
  expect(reopened.assets[0]).toEqual({...before.assets[0],materialFolderId:'child'});
  expect(reopened.clips).toEqual(before.clips);
  expect(()=>applySequenceCommand(child,{type:'set-material-folder',folderId:'duplicate',name:'素材',parentId:'a'})).toThrow('フォルダ');
  const reparented=applySequenceCommand(moved,{type:'set-material-folder',folderId:'child',name:'素材',parentId:'b'});
  expect(reparented.materialFolders?.[2]?.parentId).toBe('b');
  const detached=applySequenceCommand(reparented,{type:'set-material-folder',folderId:'child',name:'別名',parentId:null});
  expect(detached.materialFolders?.[2]).toEqual({id:'child',name:'別名'});
});

it('rejects missing parents and both direct and indirect folder cycles in stored data or edits',()=>{
  const doc={...fixture(),materialFolders:[{id:'a',name:'撮影'},{id:'b',name:'素材',parentId:'a'},{id:'c',name:'録音',parentId:'b'}]};
  for(const parentId of ['missing','a','c']){
    expect(()=>applySequenceCommand(doc,{type:'set-material-folder',folderId:'a',name:'撮影',parentId})).toThrow('フォルダ');
    const malformed={...doc,materialFolders:[{id:'a',name:'撮影',parentId},...doc.materialFolders.slice(1)]};
    expect(()=>parseSequence(JSON.stringify(malformed))).toThrow('フォルダ');
  }
});

it('keeps the other field of a folder and rejects a conflicting edit of the same field',()=>{
  const doc={...fixture(),materialFolders:[{id:'a',name:'撮影'},{id:'b',name:'編集'},{id:'c',name:'旧名',parentId:'a'}]};
  const moved=applySequenceCommand(doc,{type:'set-material-folder',folderId:'c',parentId:'b',expectedParentId:'a'});
  const renamed=applySequenceCommand(moved,{type:'set-material-folder',folderId:'c',name:'新名',expectedName:'旧名'});
  expect(renamed.materialFolders?.[2]).toEqual({id:'c',name:'新名',parentId:'b'});
  const returned=applySequenceCommand(renamed,{type:'set-material-folder',folderId:'c',parentId:'a',expectedParentId:'b'});
  expect(returned.materialFolders?.[2]).toEqual({id:'c',name:'新名',parentId:'a'});
  expect(()=>applySequenceCommand(renamed,{type:'set-material-folder',folderId:'c',parentId:null,expectedParentId:'a'}))
    .toThrow(expect.objectContaining({code:'REVISION_CONFLICT'}));
  expect(()=>applySequenceCommand(renamed,{type:'set-material-folder',folderId:'c',name:'別名',expectedName:'旧名'}))
    .toThrow(expect.objectContaining({code:'REVISION_CONFLICT'}));
});

it('keeps membership on re-registration and inherits it for the repaired recording',()=>{
  const before=fixture(),source=before.assets[0]!;
  const folder=applySequenceCommand(before,{type:'set-material-folder',folderId:'dailies',name:'撮影'});
  const filed=applySequenceCommand(folder,{type:'move-material-to-folder',assetId:source.id,folderId:'dailies'});
  const registered=applySequenceCommand(filed,{type:'register-assets',assets:[source]});
  expect(registered.assets[0]?.materialFolderId).toBe('dailies');
  const fixed={...source,id:'fixed',fingerprint:'fixed-source',file:'public/fixed.mp4',
    origin:{kind:'audio-fix' as const,from:source.id,fix:'normalize' as const}};
  const repaired=applySequenceCommand(registered,{type:'batch',commands:[
    {type:'register-assets',assets:[fixed]},
    {type:'replace-audio-source',trackId:'a1',fromAssetId:source.id,toAssetId:fixed.id},
  ]});
  expect(repaired.assets.map(asset=>asset.materialFolderId)).toEqual(['dailies','dailies']);
  expect(repaired.clips.find(clip=>clip.id==='audio')?.content).toMatchObject({assetId:fixed.id});
});
