import {describe,expect,it} from 'vitest';
import {SequenceSession} from './session';
import {fixture} from './fixtures';

const at='2026-11-21T00:00:00.000Z';
const run=(s:SequenceSession,id:string,command:Parameters<SequenceSession['execute']>[0]['command'])=>
  s.execute({sessionId:'s',expectedRevision:s.revision,executionId:id,command});

describe('session history (operation kinds per snapshot)',()=>{
  it('starts empty', ()=>{
    expect(new SequenceSession('s',fixture()).history).toEqual({entries:[],cursor:0});
  });
  it('keeps redo entries after the cursor and drops them on a new edit',()=>{
    const s=new SequenceSession('s',fixture());
    run(s,'a',{type:'add-edit-note',text:'a',frame:0,at});
    run(s,'b',{type:'add-edit-note',text:'b',frame:1,at});
    expect(s.history).toEqual({entries:['add-edit-note','add-edit-note'],cursor:2});
    run(s,'u',{type:'undo'});
    expect(s.history).toEqual({entries:['add-edit-note','add-edit-note'],cursor:1});
    run(s,'u2',{type:'undo'});
    expect(s.history.cursor).toBe(0);
    run(s,'r',{type:'redo'});
    expect(s.history).toEqual({entries:['add-edit-note','add-edit-note'],cursor:1});
    run(s,'c',{type:'update-edit-note',noteId:s.document.editNotes![0]!.id,text:'z',at});
    expect(s.history).toEqual({entries:['add-edit-note','update-edit-note'],cursor:2});
    expect(s.canRedo).toBe(false);
  });
  it('trims the oldest entry with the undo limit and stays aligned with the stacks',()=>{
    const s=new SequenceSession('s',fixture(),2);
    for(const i of [0,1,2]) run(s,'n'+i,{type:'add-edit-note',text:'t'+i,frame:i,at});
    expect(s.history).toEqual({entries:['add-edit-note','add-edit-note'],cursor:2});
  });
  it('names a batch by its first command kind',()=>{
    const s=new SequenceSession('s',fixture());
    run(s,'b',{type:'batch',commands:[{type:'add-edit-note',text:'a',frame:0,at},{type:'add-edit-note',text:'b',frame:1,at}]});
    expect(s.history.entries).toEqual(['batch:add-edit-note']);
  });
});
