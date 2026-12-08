import {completionTracks} from './rippleOwnership.testView';
import {describe,expect,it} from 'vitest';
import {applySequenceCommand,type SequenceCommand} from './commands';
import {clipEnd,sourceTimeAt,type SequenceDocument} from './model';
import {F3,F5,F6,sample,scopedCut} from './rippleScope.fixture';
import {rippleTrimPlan} from './rippleTrim';
import {rational as r} from './time';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';
import {SequenceSession} from './session';
import {editRequest} from '../../server/sequence/editRequest';
import {unlockedSide} from '../../app/native/trackEditing/lockAdjust';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';

const on=(d:SequenceDocument,id:string)=>d.clips.filter(c=>c.trackId===id);
const trim=(frame:number,preserveTrackIds=['bgm']):Extract<SequenceCommand,{type:'trim'}>=>({type:'trim',clipId:'v1',edge:'end',frame,ripple:true,preserveTrackIds});
function input(push=false){
  const d=F3(push);validateSequenceDocument(d);
  expect(on(d,'v').map(c=>[c.startFrame,clipEnd(c)])).toEqual([[0,60],[60,120]]);
  expect(on(d,'a').map(c=>[c.startFrame,clipEnd(c)])).toEqual([[0,60],[60,120]]);
  expect(d.assets[0]!.streams.every(s=>s.duration&&s.duration.num/s.duration.den>=10)).toBe(true);
  const [l,rr]=on(d,'v');expect(sourceTimeAt(l!,60,d.fps)).toEqual(r(2));
  expect(rr!.content).toMatchObject({sourceIn:push?r(3):r(2)});
  return d;
}
function protectedEqual(before:SequenceDocument,after:SequenceDocument,ids=['bgm']){
  for(const id of ids){expect(after.tracks.find(t=>t.id===id)).toEqual(before.tracks.find(t=>t.id===id));expect(on(after,id)).toEqual(on(before,id));expect(after.transitions.filter(t=>t.trackId===id)).toEqual(before.transitions.filter(t=>t.trackId===id));}
}
function checked(before:SequenceDocument,command:SequenceCommand,ids=['bgm']){
  const bytes=serializeSequence(before),next=applySequenceCommand(before,command);
  expect(serializeSequence(before)).toBe(bytes);expect(next.revision).toBe(before.revision+1);
  validateSequenceDocument(next);protectedEqual(before,next,ids);
  const saved=serializeSequence(next),loaded=parseSequence(saved);expect(serializeSequence(loaded)).toBe(saved);protectedEqual(before,loaded,ids);
  for(const track of next.tracks)for(let f=0;f<Math.max(next.sequenceEndFrame,...on(next,track.id).map(clipEnd));f++)expect(sample(loaded,track.id,f)).toEqual(sample(next,track.id,f));
  return next;
}
function surviving(before:SequenceDocument,next:SequenceDocument,tracks:string[],length:number,map:(f:number)=>number){
  for(const id of tracks)for(let f=0;f<length;f++)expect(sample(next,id,f)).toEqual(sample(before,id,map(f)));
}

describe('scoped ripple trim',()=>{
  it('F3 60→50 closes with exactly the scoped-delete archive/floors',()=>{
    const before=input();expect(rippleTrimPlan(before,trim(50))).toEqual({kind:'close',startFrame:50,endFrame:60});
    const next=checked(before,trim(50));expect(next).toEqual(scopedCut(before,50,60,['bgm']));
    expect(next.sequenceEndFrame).toBe(120);expect(next.rippleCompletion!.reference.endFrame).toBe(110);
    surviving(before,next,['v','a'],110,f=>f<50?f:f+10);
    expect(next.cutArchive!.entries[0]!.rippleScope!.trackIds).not.toContain('bgm');
  });
  it('F3 60→70 joins AV and keeps every protected BGM field',()=>{
    const before=input();expect(rippleTrimPlan(before,trim(70)).kind).toBe('join');
    const next=checked(before,trim(70));expect(on(next,'v').map(c=>[c.id,c.durationFrames])).toEqual([['v1',120]]);
    expect(on(next,'a').map(c=>[c.id,c.durationFrames])).toEqual([['a1',120]]);expect(next.sequenceEndFrame).toBe(120);
    surviving(before,next,['v','a'],120,f=>f);
  });
  it('F3 60→130 joins then pushes with strict floor equality at120',()=>{
    const before=input();expect(rippleTrimPlan(before,trim(130))).toMatchObject({kind:'join',push:{atFrame:120,delta:10}});
    const next=checked(before,trim(130));expect(on(next,'v').map(c=>[c.id,clipEnd(c)])).toEqual([['v1',130]]);
    expect(next.rippleCompletion!.reference.endFrame).toBe(120);expect(completionTracks(next).find(t=>t.trackId==='v')!.endFrame).toBe(130);
    expect(next.sequenceEndFrame).toBe(130);surviving(before,next,['v','a'],120,f=>f);
    const extended=structuredClone(before);for(const c of extended.clips.filter(c=>c.id==='v1'||c.id==='a1'))c.durationFrames=130;
    for(const id of ['v','a'])for(let f=120;f<130;f++)expect(sample(next,id,f)).toEqual(sample(extended,id,f));
  });
  it('F3 different source 60→70 pushes without splitting BGM across60',()=>{
    const before=input(true);expect(rippleTrimPlan(before,trim(70))).toEqual({kind:'push',atFrame:60,delta:10});
    const next=checked(before,trim(70));expect(on(next,'v').map(c=>[c.startFrame,clipEnd(c)])).toEqual([[0,70],[70,130]]);
    expect(next.rippleCompletion!.reference.endFrame).toBe(130);expect(next.sequenceEndFrame).toBe(130);
    for(const id of ['v','a']){surviving(before,next,[id],60,f=>f);for(let f=70;f<130;f++)expect(sample(next,id,f)).toEqual(sample(before,id,f-10));}
    expect(on(next,'bgm').map(c=>c.id)).toEqual(['music']);
  });
  it('protected audio fragments neither join nor veto a valid video-only lossless join',()=>{
    const before=input(),right=on(before,'a')[1]!;right.content={...right.content,...('sourceIn' in right.content?{sourceIn:r(3)}:{})};
    expect(rippleTrimPlan(before,trim(70,['a','bgm']))).toMatchObject({kind:'join'});
    const next=checked(before,trim(70,['a','bgm']),['a','bgm']);expect(on(next,'v')).toHaveLength(1);expect(on(next,'a').map(c=>c.id)).toEqual(on(before,'a').map(c=>c.id));
    surviving(before,next,['v'],120,f=>f);
  });
  it('protected caption referencing a joined-away provider rejects atomically',()=>{
    let before=input();const right=on(before,'a')[1]!;
    before=applySequenceCommand(before,{type:'insert',clips:[{id:'caption',name:'字幕',trackId:'t',startFrame:70,durationFrames:10,clock:{offset:r(0),rate:r(1),duration:r(10)},content:{kind:'telop',data:{text:'固定'}},anchor:{kind:'source',role:'speech',sourceAssetId:'media',clipOccurrenceId:right.id,sourceStart:r(7,3),sourceEnd:r(8,3)}}]});
    const bytes=serializeSequence(before),session=new SequenceSession('scope',before),history=session.canUndo;
    expect(()=>session.execute({sessionId:'scope',executionId:'trim',expectedRevision:before.revision,command:trim(70,['t','bgm'])})).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));
    expect(serializeSequence(before)).toBe(bytes);expect(serializeSequence(session.document)).toBe(bytes);expect(session.canUndo).toBe(history);
  });
  it('retains protected transition payload while close edits another track',()=>{
    const before=F6(true),next=checked(before,trim(50,['fixed','bgm']),['fixed','bgm']);expect(next.transitions).toEqual(before.transitions);
    surviving(before,next,['v','a'],110,f=>f<50?f:f+10);
  });
  it('joining existing hidden right material does not promote its end to a new ordinary contribution',()=>{
    const before=input();before.sequenceEndFrame=100;validateSequenceDocument(before);
    const next=checked(before,trim(70));expect(next.sequenceEndFrame).toBe(100);
    expect(next.rippleCompletion!.reference.endFrame).toBe(100);expect(completionTracks(next).map(t=>[t.trackId,t.endFrame])).toEqual([['v',100],['a',100],['bgm',100]]);
    surviving(before,next,['v','a'],120,f=>f);
  });
  it('only genuinely new extension beyond a hidden joined right end contributes',()=>{
    const before=input();before.sequenceEndFrame=100;validateSequenceDocument(before);
    const next=checked(before,trim(130));expect(next.sequenceEndFrame).toBe(130);
    expect(next.rippleCompletion!.reference.endFrame).toBe(100);expect(completionTracks(next).map(t=>[t.trackId,t.endFrame])).toEqual([['v',130],['a',130],['bgm',100]]);
    surviving(before,next,['v','a'],120,f=>f);
  });
  it('push moves clips starting at p but not a floor equal to p, and does not seed from the hidden suffix',()=>{
    const before=input(true);before.sequenceEndFrame=60;validateSequenceDocument(before);
    const next=checked(before,trim(70));expect(next.sequenceEndFrame).toBe(70);
    expect(next.rippleCompletion!.reference.endFrame).toBe(60);expect(completionTracks(next).map(t=>[t.trackId,t.endFrame])).toEqual([['v',70],['a',70],['bgm',60]]);
    for(const id of ['v','a']){expect(on(next,id)[1]!.startFrame).toBe(70);for(let f=70;f<130;f++)expect(sample(next,id,f)).toEqual(sample(before,id,f-10));}
  });
  it('protected own-speed tail remains a separate E contribution during AV push',()=>{
    let before=applySequenceCommand(F5(),{type:'split',clipIds:['v1'],frame:60});
    const right=on(before,'v')[1]!;if(right.content.kind!=='video')throw new Error('video required');right.content.sourceIn=r(3);
    validateSequenceDocument(before);expect(before.sequenceEndFrame).toBe(150);expect(before.insertOwnSpeed!.endFloor).toBe(120);
    const next=checked(before,trim(70,['own','bgm']),['own','bgm']);expect(next.sequenceEndFrame).toBe(150);expect(next.insertOwnSpeed!.endFloor).toBe(130);
    expect(next.rippleCompletion!.reference.endFrame).toBe(130);for(const id of ['v','a'])for(let f=70;f<130;f++)expect(sample(next,id,f)).toEqual(sample(before,id,f-10));
  });
  it('join rebinding updates an editable source caption before rebuilding fragments',()=>{
    const before=input(),right=on(before,'a')[1]!;
    before.clips.push({id:'caption',name:'字幕',trackId:'t',startFrame:70,durationFrames:10,clock:{offset:r(0),rate:r(1),duration:r(10)},content:{kind:'telop',data:{text:'追従'}},anchor:{kind:'source',role:'speech',sourceAssetId:'media',clipOccurrenceId:right.id,sourceStart:r(7,3),sourceEnd:r(8,3)}});
    validateSequenceDocument(before);const next=checked(before,trim(70));expect(on(next,'t')[0]!.anchor).toMatchObject({clipOccurrenceId:'a1'});surviving(before,next,['t'],120,f=>f);
  });
  it('scoped archive end references rebind before join and remain restorable with all frames intact',()=>{
    const original=input(),before=scopedCut(original,110,120,['bgm']),right=on(before,'v')[1]!;
    expect(before.cutArchive!.entries[0]!.trackBoundaries!.flatMap(b=>b.boundary.references)).toContainEqual(expect.objectContaining({clipId:right.id,edge:'end'}));
    const next=checked(before,trim(70));expect(next.cutArchive!.entries[0]!.trackBoundaries!.flatMap(b=>b.boundary.references)).toContainEqual(expect.objectContaining({clipId:'v1',edge:'end'}));
    const restored=checked(next,{type:'restore-cut',entryId:next.cutArchive!.entries[0]!.id});
    surviving(original,restored,['v','a'],120,f=>f);expect(restored.sequenceEndFrame).toBe(120);
  });
  it('push preserves animated caption effect/keyframe clocks on every retained frame',()=>{
    const before=input(true);before.clips.push({id:'animated',name:'字幕',trackId:'t',startFrame:20,durationFrames:80,clock:{offset:r(-4),rate:r(2),duration:r(160)},
      visual:{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[{frame:r(0),value:{opacity:0}},{frame:r(80),value:{opacity:1}}],keyframeClock:{offset:r(3),rate:r(2),duration:r(160)}},
      content:{kind:'telop',data:{text:'時計'}}});validateSequenceDocument(before);
    const next=checked(before,trim(70));expect(on(next,'t')).toHaveLength(2);
    for(let f=0;f<60;f++)expect(sample(next,'t',f)).toEqual(sample(before,'t',f));for(let f=70;f<110;f++)expect(sample(next,'t',f)).toEqual(sample(before,'t',f-10));
  });
  it('insufficient extension source rejects with unchanged bytes and session history',()=>{
    const before=input();for(const stream of before.assets[0]!.streams)stream.duration=r(4);
    validateSequenceDocument(before);const session=new SequenceSession('scope',before),bytes=serializeSequence(session.document);
    expect(()=>session.execute({sessionId:'scope',executionId:'short-source',expectedRevision:before.revision,command:trim(130)})).toThrow(/素材の終端/);
    expect(serializeSequence(session.document)).toBe(bytes);expect(session.canUndo).toBe(false);expect(serializeSequence(before)).toBe(bytes);
  });
  it('scoped child changes notes and revision once, and undo restores content',()=>{
    let before=applySequenceCommand(input(true),{type:'add-edit-note',text:'指示',frame:90,at:'2026-11-15T00:00:00.000Z'});
    delete before.editNotes![0]!.anchor;before.editNotes![0]!.resolution='frame-only';
    const session=new SequenceSession('scope',before);
    session.execute({sessionId:'scope',executionId:'batch',expectedRevision:before.revision,command:{type:'batch',commands:[trim(70)]}});
    const next=session.document;expect(next.editNotes![0]!.frame).toBe(100);expect(next.revision).toBe(before.revision+1);protectedEqual(before,next);
    session.execute({sessionId:'scope',executionId:'undo',expectedRevision:next.revision,command:{type:'undo'}});
    expect({...session.document,revision:before.revision}).toEqual(parseSequence(serializeSequence(before)));
  });
  it('free notes stay on the protected main-video axis while audio alone pushes',()=>{
    const before=applySequenceCommand(input(),{type:'add-edit-note',text:'指示',frame:90,at:'2026-11-15T00:00:00.000Z'});
    const right=on(before,'a')[1]!;if(right.content.kind!=='audio')throw new Error('audio required');right.content.sourceIn=r(3);
    delete before.editNotes![0]!.anchor;before.editNotes![0]!.resolution='frame-only';validateSequenceDocument(before);
    const next=checked(before,{...trim(70,['v','bgm']),clipId:'a1'},['v','bgm']);expect(next.editNotes![0]!.frame).toBe(90);
    expect(on(next,'a').map(c=>[c.startFrame,clipEnd(c)])).toEqual([[0,70],[70,130]]);for(let f=70;f<130;f++)expect(sample(next,'a',f)).toEqual(sample(before,'a',f-10));
  });
  it.each([50,70,130])('empty scope remains byte-identical to omitted scope for frame%i',frame=>{
    const before=input(),command=trim(frame,[]),legacy={...command};delete legacy.preserveTrackIds;
    const next=applySequenceCommand(before,command);expect(serializeSequence(next)).toBe(serializeSequence(applySequenceCommand(before,legacy)));expect(next.schemaVersion).toBe(2);expect(next.rippleCompletion).toBeUndefined();
  });
  it('scope validation and a protected direct target reject before no-op',()=>{
    const before=input(),bytes=serializeSequence(before);
    for(const preserveTrackIds of [['missing'],['bgm','bgm']])expect(()=>applySequenceCommand(before,trim(60,preserveTrackIds))).toThrow();
    expect(()=>applySequenceCommand(before,trim(60,['v']))).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));expect(serializeSequence(before)).toBe(bytes);
  });
  it.each([true,false])('push source-reference conflict is atomic when caption protection is %s',protectedCaption=>{
    const before=input(true),right=on(before,'a')[1]!;
    before.clips.push({id:'caption',name:'字幕',trackId:'t',startFrame:70,durationFrames:10,clock:{offset:r(0),rate:r(1),duration:r(10)},content:{kind:'telop',data:{text:'追従'}},anchor:{kind:'source',role:'speech',sourceAssetId:'media',clipOccurrenceId:right.id,sourceStart:r(7,3),sourceEnd:r(8,3)}});
    validateSequenceDocument(before);const bytes=serializeSequence(before);
    expect(()=>applySequenceCommand(before,trim(70,protectedCaption?['t','bgm']:['a','bgm']))).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));expect(serializeSequence(before)).toBe(bytes);
  });
  it.each([50,70,130])('explicit UI-shaped scope survives existing adjustment, HTTP parsing, and core (%i)',frame=>{
    const before=input(),command=trim(frame);
    const ui=unlockedSide(before,command,new Set(['bgm']));expect(ui.command).toBe(command);
    const parsed=editRequest({sessionId:'s',executionId:'trim',expectedRevision:before.revision,command:ui.command});
    expect(serializeSequence(applySequenceCommand(before,parsed.command as SequenceCommand))).toBe(serializeSequence(applySequenceCommand(before,trim(frame))));
  });
  it('core and HTTP both reject a scope on ordinary trim, including an empty scope',()=>{
    const before=input(),bytes=serializeSequence(before);
    for(const preserveTrackIds of [[],['bgm']]){
      const command={...trim(60,preserveTrackIds),ripple:false};
      expect(()=>editRequest({sessionId:'s',executionId:'trim',expectedRevision:before.revision,command})).toThrow();
      expect(()=>applySequenceCommand(before,command)).toThrow(expect.objectContaining({code:'INVALID_RANGE'}));
    }
    expect(serializeSequence(before)).toBe(bytes);
  });
});
