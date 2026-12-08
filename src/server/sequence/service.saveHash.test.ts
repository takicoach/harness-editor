import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {SequenceDocument} from '../../core/sequence/model';
import {SequenceStore} from './store';
import {SequenceService} from './service';
function document(revision=0,name='編集'):SequenceDocument{return {schemaVersion:2,id:'project',name,revision,fps:{num:30,den:1},resolution:{width:1920,height:1080},sequenceEndFrame:0,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};}
let directory:string;
beforeEach(()=>{directory=mkdtempSync(join(tmpdir(),'harness-save-hash-'));new SequenceStore(directory).save({expectedSavedRevision:null,executionId:'initial',document:document()});});
afterEach(()=>{vi.restoreAllMocks();rmSync(directory,{recursive:true,force:true});});
const edit=(service:SequenceService,sessionId:string)=>service.execute(directory,{sessionId,expectedRevision:0,executionId:'ducking',command:{type:'set-ducking',patch:{enabled:true,strength:'mid'}}});

// current() が確認した保存済みハッシュを、ロック内で照合できるよう store.save へ渡す（確認からロック取得までの窓を閉じる）。
it('passes the verified saved content hash to the store so the lock re-checks it',()=>{
  const service=new SequenceService(),state=service.open(directory),edited=edit(service,state.sessionId);
  const save=vi.spyOn(SequenceStore.prototype,'save');
  service.save(directory,{sessionId:state.sessionId,expectedRevision:edited.document.revision,expectedSavedRevision:0,executionId:'save-1'});
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]![0]).toMatchObject({expectedSavedRevision:0,expectedContentHash:state.savedContentHash});
});
it('replays the same save request (hash included) for a retried execution id',()=>{
  const service=new SequenceService(),state=service.open(directory),edited=edit(service,state.sessionId);
  const request={sessionId:state.sessionId,expectedRevision:edited.document.revision,expectedSavedRevision:0,executionId:'save-retry'};
  const first=service.save(directory,request);
  const save=vi.spyOn(SequenceStore.prototype,'save');
  const second=service.save(directory,request);
  expect(first.replayed).toBe(false);expect(second.replayed).toBe(true);
  expect(save.mock.calls[0]![0]).toMatchObject({expectedContentHash:state.savedContentHash});
  expect(second.savedRevision).toBe(first.savedRevision);
});
it('rejects a same-revision external rewrite that slips in before the lock',()=>{
  const service=new SequenceService(),state=service.open(directory),edited=edit(service,state.sessionId);
  // current() の確認は通し、その直後（ロック取得前）に同じ版番号のまま外部が内容を書き換えた状況を作る。
  // 正規の store.save は同じ版で別の内容を拒むので、外部の書き手としてファイルを直接書き換える。
  const peek=SequenceStore.prototype.peek;
  vi.spyOn(SequenceStore.prototype,'peek').mockImplementationOnce(function(this:SequenceStore){
    const seen=peek.call(this);
    writeFileSync(join(directory,'.harness','project.v2.json'),JSON.stringify({format:'harness-sequence',version:2,document:document(0,'外部が同じ版で上書き'),receipts:[]})+'\n');
    return seen;
  });
  expect(()=>service.save(directory,{sessionId:state.sessionId,expectedRevision:edited.document.revision,expectedSavedRevision:0,executionId:'save-2'})).toThrow(/外部で変更/);
});
