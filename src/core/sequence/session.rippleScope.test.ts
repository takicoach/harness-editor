import {describe,expect,it} from 'vitest';
import {applySequenceCommand,type SequenceCommand} from './commands';
import {SequenceSession} from './session';
import {serializeSequence,sequenceContentBytes} from './validate';
import {F0,F4,F5} from './rippleScope.fixture';
import {editRequest} from '../../server/sequence/editRequest';
import {ownershipCut,ownershipInput} from './rippleOwnershipV2.fixture';
import {parseSequence,validateSequenceDocument} from './validate';
import {parseSequence as oldReader} from './__fixtures__/stage3d-old-reader/reader.mjs';

const cut:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']};
describe('scoped session snapshots and receipts',()=>{
 it.each([['F0',F0],['F4',F4],['F5',F5]] as const)('%s has canonical local parity, replay safety and one-step Undo/Redo',(_name,make)=>{
  const before=make(),bytes=serializeSequence(before),session=new SequenceSession('s',before);
  const request=editRequest({sessionId:'s',expectedRevision:before.revision,executionId:'cut',command:cut});
  const result=session.execute(request),after=serializeSequence(result.document);
  expect(after).toBe(serializeSequence(applySequenceCommand(before,cut)));
  expect(result).toMatchObject({changed:true,replayed:false,appliedRevision:before.revision+1});
  expect(session.execute(request)).toMatchObject({replayed:true,appliedRevision:result.appliedRevision});
  expect(serializeSequence(session.document)).toBe(after);
  expect(()=>session.execute({...request,executionId:'stale'})).toThrow(expect.objectContaining({code:'REVISION_CONFLICT'}));
  expect(()=>session.execute({...request,command:{type:'set-track-enabled',trackId:'t',enabled:false}})).toThrow(expect.objectContaining({code:'REVISION_CONFLICT'}));
  expect(serializeSequence(session.document)).toBe(after);
  const undo=session.execute(editRequest({sessionId:'s',expectedRevision:session.revision,executionId:'undo',command:{type:'undo'}}));
  expect(undo.document.schemaVersion).toBe(2);expect(sequenceContentBytes(undo.document)).toBe(sequenceContentBytes(before));
  expect(session.canUndo).toBe(false);expect(session.canRedo).toBe(true);
  const redo=session.execute(editRequest({sessionId:'s',expectedRevision:session.revision,executionId:'redo',command:{type:'redo'}}));
  expect(redo.document.schemaVersion).toBe(3);expect(sequenceContentBytes(redo.document)).toBe(sequenceContentBytes(result.document));
  expect(session.canUndo).toBe(true);expect(session.canRedo).toBe(false);
  // Earlier lazy receipts retain their own snapshots through later cursor movement.
  expect(serializeSequence(result.document)).toBe(after);expect(serializeSequence(before)).toBe(bytes);
 });
 it.each([F0,F4,F5])('does not publish a partial archive, completion, revision or history after a late batch error',make=>{
  const session=new SequenceSession('s',make()),before=serializeSequence(session.document);
  const command:SequenceCommand={type:'batch',commands:[cut,{type:'remove-track',trackId:'missing'}]};
  const request=editRequest({sessionId:'s',expectedRevision:session.revision,executionId:'failed',command});
  expect(()=>session.execute(request)).toThrow();
  expect(serializeSequence(session.document)).toBe(before);expect([session.canUndo,session.canRedo]).toEqual([false,false]);
  // A failed execution does not reserve the id or add an invisible history step.
  const result=session.execute({...request,command:cut});expect(result.replayed).toBe(false);
  session.execute({...request,expectedRevision:session.revision,executionId:'undo',command:{type:'undo'}});
  expect(sequenceContentBytes(session.document)).toBe(sequenceContentBytes(make()));expect(session.canUndo).toBe(false);
 });
 it('preserves original bytes and empty history for all-protected no-op and dependency rejection',()=>{
  for(const preserveTrackIds of [F0().tracks.map(t=>t.id),['t']]){
   const session=new SequenceSession('s',F0()),before=serializeSequence(session.document);
   const request=editRequest({sessionId:'s',expectedRevision:0,executionId:'cut',command:{...cut,preserveTrackIds}});
   if(preserveTrackIds.length===1)expect(()=>session.execute(request)).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));
   else expect(session.execute(request).changed).toBe(false);
   expect(serializeSequence(session.document)).toBe(before);expect([session.canUndo,session.canRedo]).toEqual([false,false]);
  }
 });
});

describe('O6 whole archive session history',()=>{
 it.each([false,true])('全段の新規/旧形式復元は一段の履歴として保存し、拒否では履歴を変えない（旧=%s）',legacy=>{
  const input=legacy?oldReader(serializeSequence(applySequenceCommand(ownershipInput(),{type:'ripple-delete',startFrame:30,endFrame:60}))):ownershipCut();
  validateSequenceDocument(input);
  const session=new SequenceSession('whole',parseSequence(serializeSequence(input)));
  let serial=0;
  const execute=(command:SequenceCommand|{type:'undo'}|{type:'redo'})=>session.execute(editRequest({sessionId:'whole',expectedRevision:session.revision,executionId:`step-${serial++}`,command}));
  execute({type:'ripple-delete',startFrame:40,endFrame:50,...(legacy?{preserveTrackIds:['bgm']}:{})});
  const before=sequenceContentBytes(session.document),entry=legacy?session.document.cutArchive!.entries.find(e=>!e.rippleScope)!:session.document.cutArchive!.entries.at(-1)!;
  const priorIds=new Set(session.document.clips.map(c=>c.id));
  const result=execute({type:'restore-cut',entryId:entry.id}),restored=sequenceContentBytes(result.document);
  const root=result.document.rippleCompletion;if(root?.version!==2)throw new Error('missing v2');
  expect(root.opaqueGroups.length).toBe(legacy?2:0);
  execute({type:'undo'});expect(sequenceContentBytes(session.document)).toBe(before);
  execute({type:'redo'});expect(sequenceContentBytes(session.document)).toBe(restored);
  const audio=session.document.clips.find(c=>c.trackId==='a'&&!priorIds.has(c.id))!;
  const request=editRequest({sessionId:'whole',expectedRevision:session.revision,executionId:'role-change',command:{type:'trim',clipId:audio.id,edge:'start',frame:audio.startFrame+1,linked:false}});
  if(legacy){
   const bytes=serializeSequence(session.document),history=[session.canUndo,session.canRedo];
   expect(()=>session.execute(request)).toThrow(expect.objectContaining({code:'COMPLETION_OWNERSHIP_UNKNOWN'}));
   expect(serializeSequence(session.document)).toBe(bytes);expect([session.canUndo,session.canRedo]).toEqual(history);
   // Refusal does not reserve the receipt ID or create a phantom undo step.
   session.execute({...request,command:{type:'undo'}});expect(sequenceContentBytes(session.document)).toBe(before);
  }else{
   const changed=session.execute(request);expect(session.execute(request).replayed).toBe(true);
   const completion=changed.document.rippleCompletion;if(completion?.version!==2)throw new Error('missing v2');
   const owner=completion.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId===audio.id)!;
   expect(completion.tracks.flatMap(t=>t.credits).filter(c=>c.owner.kind==='known'&&c.owner.ownerId===owner.id).map(c=>[c.speedAxis,c.endFrame])).toEqual([['fixed',50]]);
  }
 });
 it('新規全段snapshot後のbatch失敗は文書と空履歴を原子的に保つ',()=>{
  const session=new SequenceSession('whole-fail',ownershipCut()),bytes=serializeSequence(session.document);
  const request=editRequest({sessionId:'whole-fail',expectedRevision:session.revision,executionId:'failed',command:{type:'batch',commands:[{type:'ripple-delete',startFrame:40,endFrame:50},{type:'remove-track',trackId:'absent'}]}});
  expect(()=>session.execute(request)).toThrow();expect(serializeSequence(session.document)).toBe(bytes);expect([session.canUndo,session.canRedo]).toEqual([false,false]);
 });
});

describe('O6 whole restore policy in session history',()=>{
 it.each([false,true])('全段の判別子は切り出し・部分復元・Undo/Redo・保存往復で有無を保つ（限定参加=%s）',scoped=>{
  const session=new SequenceSession('policy',ownershipCut());
  let serial=0;
  const execute=(command:SequenceCommand|{type:'undo'}|{type:'redo'})=>session.execute(editRequest({sessionId:'policy',expectedRevision:session.revision,executionId:`policy-${serial++}`,command}));
  const marked=(d:typeof session.document,cutId:string)=>d.cutArchive!.entries.filter(e=>e.origin.cutId===cutId).map(e=>Object.hasOwn(e.rippleScope!,'restorePolicy'));
  execute({type:'ripple-delete',startFrame:40,endFrame:50,...(scoped?{preserveTrackIds:['bgm']}:{})});
  const entry=session.document.cutArchive!.entries.at(-1)!,cutBytes=sequenceContentBytes(session.document);
  expect(marked(session.document,entry.origin.cutId)).toEqual([!scoped]);
  execute({type:'restore-cut',entryId:entry.id,range:{startFrame:2,endFrame:8}});
  const partialBytes=sequenceContentBytes(session.document);
  expect(marked(session.document,entry.origin.cutId)).toEqual([!scoped,!scoped]);
  execute({type:'undo'});expect(sequenceContentBytes(session.document)).toBe(cutBytes);expect(marked(session.document,entry.origin.cutId)).toEqual([!scoped]);
  execute({type:'redo'});expect(sequenceContentBytes(session.document)).toBe(partialBytes);
  const reopened=parseSequence(serializeSequence(session.document));
  expect(marked(reopened,entry.origin.cutId)).toEqual([!scoped,!scoped]);
  const bytes=serializeSequence(session.document),history=[session.canUndo,session.canRedo];
  expect(()=>execute({type:'restore-cut',entryId:entry.id,range:{startFrame:0,endFrame:99}})).toThrow();
  expect(serializeSequence(session.document)).toBe(bytes);expect([session.canUndo,session.canRedo]).toEqual(history);
 });
});
