import {expect,it} from 'vitest';
import {editRequest} from './editRequest';

const body=(command:unknown)=>({sessionId:'s',executionId:'e',expectedRevision:0,command});

it('accepts folder creation, moving a material, and returning it to the root',()=>{
  for(const command of [
    {type:'set-material-folder',folderId:'day-1',name:'撮影'},
    {type:'set-material-folder',folderId:'clip-1',name:'候補',parentId:'day-1'},
    {type:'set-material-folder',folderId:'clip-1',name:'候補',parentId:null},
    {type:'set-material-folder',folderId:'clip-1',parentId:null,expectedParentId:'day-1'},
    {type:'set-material-folder',folderId:'clip-1',name:'改名',expectedName:'候補'},
    {type:'move-material-to-folder',assetId:'asset-1',folderId:'day-1'},
    {type:'move-material-to-folder',assetId:'asset-1',folderId:null},
  ]) expect(editRequest(body(command)).command).toEqual(command);
});

it.each([
  {type:'set-material-folder',folderId:'../path',name:'name'},
  {type:'set-material-folder',folderId:'folder',name:7},
  {type:'set-material-folder',folderId:'folder',name:'\u0000'},
  {type:'set-material-folder',folderId:'folder',name:'撮影',parentId:'../path'},
  {type:'set-material-folder',folderId:'folder',name:'撮影',parentId:42},
  {type:'set-material-folder',folderId:'folder',name:'撮影',expectedParentId:42},
  {type:'set-material-folder',folderId:'folder',name:'撮影',expectedName:42},
  {type:'move-material-to-folder',assetId:1,folderId:null},
  {type:'move-material-to-folder',assetId:'asset',folderId:'../path'},
  {type:'move-material-to-folder',assetId:'asset'},
])('rejects malformed folder commands before applying them (%j)',command=>{
  expect(()=>editRequest(body({type:'batch',commands:[command]}))).toThrow(expect.objectContaining({status:400}));
});
