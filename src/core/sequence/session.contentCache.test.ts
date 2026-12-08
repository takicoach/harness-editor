import {afterEach,expect,it,vi} from 'vitest';
import {SequenceSession} from './session';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import type {SequenceDocument} from './model';

// 第2弾 ステップ4: サーバーの適用は 1 コマンドにつき文書全体の正規化・文字列化を 1 回だけ行う（入力の内容バイトは session が覚える）。
// Undo/Redo は保持中の文書に版を付け替えるだけで、parse∘serialize（実案件 3 MB で 95 ms）をしない。
/** 文書全体の JSON.stringify の回数。正規化した内容（schemaVersion を持つ）だけを数え、stableRequest の小さな文字列化は数えない。 */
function fullStringifies(spy:{mock:{calls:readonly unknown[][]}}):number{
  return spy.mock.calls.filter(([value])=>!!value&&typeof value==='object'&&'schemaVersion' in (value as object)).length;
}
const on={type:'set-ducking',patch:{enabled:true,strength:'mid'}} as const;
const off={type:'set-ducking',patch:{enabled:false,strength:'mid'}} as const;
afterEach(()=>vi.restoreAllMocks());

it('stringifies the whole document twice for a bare apply (input and result) but once per command inside a session',()=>{
  const doc=fixture();
  const bare=vi.spyOn(JSON,'stringify');applySequenceCommand(doc,on);
  expect(fullStringifies(bare)).toBe(2);bare.mockRestore();
  const session=new SequenceSession('s',doc);
  session.execute({sessionId:'s',expectedRevision:doc.revision,executionId:'e1',command:on});
  const spy=vi.spyOn(JSON,'stringify');
  const receipt=session.execute({sessionId:'s',expectedRevision:doc.revision+1,executionId:'e2',command:off});
  expect(fullStringifies(spy)).toBe(1);
  expect(receipt).toMatchObject({appliedRevision:doc.revision+2,changed:true,replayed:false});
  expect(session.document.ducking?.enabled).toBe(false);
});
it('detects a no-op from the remembered bytes: same patch again changes nothing and bumps no revision',()=>{
  const doc=fixture(),session=new SequenceSession('s',doc);
  session.execute({sessionId:'s',expectedRevision:doc.revision,executionId:'e1',command:on});
  const spy=vi.spyOn(JSON,'stringify');
  const receipt=session.execute({sessionId:'s',expectedRevision:doc.revision+1,executionId:'e2',command:on});
  expect(fullStringifies(spy)).toBe(1);
  expect(receipt).toMatchObject({appliedRevision:doc.revision+1,changed:false});
  expect(session.revision).toBe(doc.revision+1);
});
it('undo and redo reuse the kept documents: no document stringify, no JSON.parse, same content with the next revision',()=>{
  const doc=fixture(),session=new SequenceSession('s',doc);
  session.execute({sessionId:'s',expectedRevision:doc.revision,executionId:'e1',command:on});
  const afterFirst=session.document;
  session.execute({sessionId:'s',expectedRevision:doc.revision+1,executionId:'e2',command:off});
  const afterSecond=session.document;
  const stringify=vi.spyOn(JSON,'stringify'),parse=vi.spyOn(JSON,'parse');
  const undone=session.execute({sessionId:'s',expectedRevision:doc.revision+2,executionId:'u1',command:{type:'undo'}});
  expect(fullStringifies(stringify)).toBe(0);expect(parse).not.toHaveBeenCalled();
  expect(undone.document).toStrictEqual({...afterFirst,revision:doc.revision+3} as SequenceDocument);
  const redone=session.execute({sessionId:'s',expectedRevision:doc.revision+3,executionId:'r1',command:{type:'redo'}});
  expect(fullStringifies(stringify)).toBe(0);expect(parse).not.toHaveBeenCalled();
  expect(redone.document).toStrictEqual({...afterSecond,revision:doc.revision+4} as SequenceDocument);
  // 履歴の文書は共有されない: 受領の写しを書き換えても session の文書は変わらない
  undone.document.ducking!.enabled=!undone.document.ducking!.enabled;
  expect(session.document.ducking?.enabled).toBe(false);
});
it('a command after undo still stringifies only once (the undone document keeps its remembered bytes)',()=>{
  const doc=fixture(),session=new SequenceSession('s',doc);
  session.execute({sessionId:'s',expectedRevision:doc.revision,executionId:'e1',command:on});
  session.execute({sessionId:'s',expectedRevision:doc.revision+1,executionId:'e2',command:off});
  session.execute({sessionId:'s',expectedRevision:doc.revision+2,executionId:'u1',command:{type:'undo'}});
  const spy=vi.spyOn(JSON,'stringify');
  const receipt=session.execute({sessionId:'s',expectedRevision:doc.revision+3,executionId:'e3',command:off});
  expect(fullStringifies(spy)).toBe(1);
  expect(receipt).toMatchObject({appliedRevision:doc.revision+4,changed:true});
});
// Codex レビュー（2026-10-17・P2）: 加算後の全文検証を外したので、版が安全な整数を超える時は適用・Undo とも同じ文言で拒む。
it('refuses to step the revision past the safe integer range, for a command and for undo',()=>{
  const top={...fixture(),revision:Number.MAX_SAFE_INTEGER};
  expect(()=>applySequenceCommand(top,on)).toThrow('編集データの時刻または版が不正です');
  const near=new SequenceSession('s',{...fixture(),revision:Number.MAX_SAFE_INTEGER-1});
  near.execute({sessionId:'s',expectedRevision:Number.MAX_SAFE_INTEGER-1,executionId:'e1',command:on});
  expect(near.revision).toBe(Number.MAX_SAFE_INTEGER);
  expect(()=>near.execute({sessionId:'s',expectedRevision:Number.MAX_SAFE_INTEGER,executionId:'u1',command:{type:'undo'}})).toThrow('編集データの時刻または版が不正です');
  expect(near.revision).toBe(Number.MAX_SAFE_INTEGER);
});
