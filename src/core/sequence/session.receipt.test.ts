import {afterEach,expect,it,vi} from 'vitest';
import type {SequenceDocument} from './model';
import {SequenceSession} from './session';
import {applySequenceCommand} from './commands';

function document(revision=0):SequenceDocument{return {schemaVersion:2,id:'project',name:'編集',revision,fps:{num:30,den:1},resolution:{width:1920,height:1080},sequenceEndFrame:0,background:'#000000',assets:[],tracks:[],clips:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'}};}
const command={type:'set-ducking',patch:{enabled:true,strength:'mid'}} as const;
afterEach(()=>vi.restoreAllMocks());

// 第1弾 ステップ18: 受領（EditReceipt）の document は読まれた時だけ複製する。service は応答用に別途 state() で複製するので、ここで毎回複製すると 1 コマンドで 2 回になる。
it('adds no clone of its own: execute clones exactly as often as the bare apply does',()=>{
  const session=new SequenceSession('s',document()),base=session.document,clone=vi.spyOn(globalThis,'structuredClone');
  applySequenceCommand(base,command);const applyClones=clone.mock.calls.length;
  clone.mockClear();
  const receipt=session.execute({sessionId:'s',expectedRevision:0,executionId:'duck',command});
  expect(clone.mock.calls.length).toBe(applyClones);
  expect(receipt).toMatchObject({executionId:'duck',appliedRevision:1,changed:true,replayed:false});
});
it('still hands out a fresh copy of the current document when the receipt is read (tests and callers that need it)',()=>{
  const session=new SequenceSession('s',document());
  const receipt=session.execute({sessionId:'s',expectedRevision:0,executionId:'duck',command});
  const clone=vi.spyOn(globalThis,'structuredClone');
  const read=receipt.document;expect(clone).toHaveBeenCalledTimes(1);
  expect(read.revision).toBe(1);expect(read.ducking.enabled).toBe(true);
  read.ducking.enabled=false;expect(session.document.ducking.enabled).toBe(true);
  expect(Object.keys(receipt)).toContain('document');
});
// Codex レビュー（2026-10-17・P2）: 受領を持ったまま次の編集や Undo をしても、以前の受領が返す文書は受領時点のまま。
it('keeps an earlier receipt pinned to the document of its own execution after later edits and undo',()=>{
  const session=new SequenceSession('s',document());
  const first=session.execute({sessionId:'s',expectedRevision:0,executionId:'duck',command});
  session.execute({sessionId:'s',expectedRevision:1,executionId:'off',command:{type:'set-ducking',patch:{enabled:false,strength:'mid'}}});
  session.execute({sessionId:'s',expectedRevision:2,executionId:'undo',command:{type:'undo'}});
  expect(session.revision).toBe(3);
  const read=first.document;
  expect(read.revision).toBe(1);expect(read.ducking.enabled).toBe(true);
  read.ducking.enabled=false;expect(first.document.ducking.enabled).toBe(true);
});
