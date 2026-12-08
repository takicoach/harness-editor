import {describe,expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {F0,scopedCut} from './rippleScope.fixture';
import {parseSequence,serializeSequence} from './validate';

describe('scoped delete note axis',()=>{
  it.each([false,true])('maps free note75 on the main video axis, protected=%s',protectedMain=>{
    const doc=applySequenceCommand(F0(),{type:'add-edit-note',text:'指示',frame:75,at:'2026-11-15T00:00:00.000Z'});
    delete doc.editNotes![0]!.anchor;doc.editNotes![0]!.resolution='frame-only';
    const bytes=serializeSequence(doc),next=scopedCut(doc,30,60,protectedMain?['v','bgm']:['bgm']);
    expect(next.sequenceEndFrame).toBe(120);expect(next.editNotes![0]!.frame).toBe(protectedMain?75:45);expect(serializeSequence(doc)).toBe(bytes);expect(parseSequence(serializeSequence(next))).toEqual(next);
  });
  it('keeps anchor relocation source based',()=>{
    const doc=applySequenceCommand(F0(),{type:'add-edit-note',text:'指示',frame:75,at:'2026-11-15T00:00:00.000Z'}),note=doc.editNotes![0]!;
    const next=scopedCut(doc,30,60,['bgm']);expect(next.editNotes![0]).toMatchObject({frame:45,resolution:'exact',anchor:{sourceTime:note.anchor!.sourceTime}});
  });
  it('uses completion reference when there is no main video',()=>{
    const source=F0();source.main={videoTrackId:'t',audioTrackId:'a'};
    const doc=applySequenceCommand(source,{type:'add-edit-note',text:'指示',frame:75,at:'2026-11-15T00:00:00.000Z'});
    const next=scopedCut(doc,30,60,['v','a','t']);expect(next.editNotes![0]!.frame).toBe(75);
  });
  it('does not relocate a scoped child twice at the batch parent',()=>{
    const doc=applySequenceCommand(F0(),{type:'add-edit-note',text:'指示',frame:75,at:'2026-11-15T00:00:00.000Z'});delete doc.editNotes![0]!.anchor;doc.editNotes![0]!.resolution='frame-only';
    const next=applySequenceCommand(doc,{type:'batch',commands:[{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']}]});expect(next.editNotes![0]!.frame).toBe(45);expect(next.revision).toBe(doc.revision+1);
  });
});
