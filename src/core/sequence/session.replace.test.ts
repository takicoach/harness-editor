import {describe,expect,it} from 'vitest';
import {SequenceSession} from './session';
import {fixture} from './fixtures';
import {sequenceContentBytes} from './validate';

const at='2026-11-21T00:00:00.000Z';
const run=(s:SequenceSession,id:string,command:Parameters<SequenceSession['execute']>[0]['command'])=>
  s.execute({sessionId:'s',expectedRevision:s.revision,executionId:id,command});

describe('session.replace（版の履歴の「この版に戻す」）',()=>{
  it('戻す先の中身にし、版を進め、取り消し 1 回で戻す前へ帰れる',()=>{
    const s=new SequenceSession('s',fixture());
    const old=s.document;
    run(s,'a',{type:'add-edit-note',text:'a',frame:0,at});
    const edited=s.document;
    s.replace({...old,revision:0});
    expect(s.revision).toBe(edited.revision+1);
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(old));
    expect(s.history).toEqual({entries:['add-edit-note','restore-version'],cursor:2});
    run(s,'u',{type:'undo'});
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(edited));
    run(s,'r',{type:'redo'});
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(old));
  });
  it('やり直しの履歴は捨てる（新しい編集と同じ）',()=>{
    const s=new SequenceSession('s',fixture());
    const old=s.document;
    run(s,'a',{type:'add-edit-note',text:'a',frame:0,at});
    run(s,'u',{type:'undo'});
    expect(s.canRedo).toBe(true);
    s.replace(old);
    expect(s.canRedo).toBe(false);
  });
  it('不正な文書は受け付けず、状態を変えない',()=>{
    const s=new SequenceSession('s',fixture());
    const before=s.revision;
    expect(()=>s.replace({...s.document,clips:[{id:''}]} as never)).toThrow();
    expect(s.revision).toBe(before);
    expect(s.canUndo).toBe(false);
  });
  it('rollbackReplace: 戻した直後なら取り下げて戻す前の中身・履歴・やり直しに帰す（版は進める）。後に編集が入っていたら何もしない',()=>{
    const s=new SequenceSession('s',fixture());
    const old=s.document;
    run(s,'a',{type:'add-edit-note',text:'a',frame:0,at});
    run(s,'b',{type:'add-edit-note',text:'b',frame:1,at});
    run(s,'u',{type:'undo'});
    const before=s.document, history=s.history;
    s.replace({...old,revision:0});
    const restored=s.revision;
    expect(s.rollbackReplace(restored-1)).toBe(false);
    expect(s.rollbackReplace(restored)).toBe(true);
    expect(s.revision).toBe(restored+1);
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(before));
    expect(s.history).toEqual(history);
    expect(s.canRedo).toBe(true);
    expect(s.rollbackReplace(s.revision)).toBe(false);
    s.replace({...old,revision:0});
    run(s,'c',{type:'add-edit-note',text:'c',frame:2,at});
    const edited=s.document;
    expect(s.rollbackReplace(s.revision)).toBe(false);
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(edited));
  });
  it('rollbackReplace: 履歴が満杯の時に replace で押し出した一番古い取り消し点も、取り下げで戻す',()=>{
    const s=new SequenceSession('s',fixture(),2);
    const old=s.document;
    run(s,'a',{type:'add-edit-note',text:'a',frame:0,at});
    run(s,'b',{type:'add-edit-note',text:'b',frame:1,at});
    const history=s.history, before=s.document;
    expect(history.entries).toHaveLength(2);
    s.replace({...old,revision:0});
    expect(s.rollbackReplace(s.revision)).toBe(true);
    expect(s.history).toEqual(history);
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(before));
    run(s,'u1',{type:'undo'});
    run(s,'u2',{type:'undo'});
    expect(sequenceContentBytes(s.document)).toBe(sequenceContentBytes(old));
  });
});
