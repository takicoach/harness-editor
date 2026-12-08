import {completionTracks} from './rippleOwnership.testView';
import {describe,expect,it} from 'vitest';
import {applySequenceCommand,extractSequenceWindow} from './commands';
import {F0,F2,F6,sample,scopedCut} from './rippleScope.fixture';
import {parseSequence,serializeSequence} from './validate';
import {validateSequenceDocument} from './validate';
import {lockedSnapshot,lockVerdict} from '../../app/native/trackEditing/trackLock';
import {rational as r} from './time';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {editRequest} from '../../server/sequence/editRequest';
import {SequenceSession} from './session';
import type {SequenceCommand} from './commands';

describe('scoped delete fragments',()=>{
  it('A01 keeps every protected field and every editable source/effect/keyframe sample',()=>{
    const doc=F0();
    const video=doc.clips[0]!;video.clock={offset:r(7,3),rate:r(3,2),duration:r(180)};
    video.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframeClock:{offset:r(2),rate:r(2),duration:r(240)},keyframes:[]};
    doc.clips.find(c=>c.id==='music')!.clock={offset:r(13,7),rate:r(5,3),duration:r(240)};
    const bytes=serializeSequence(doc),before=structuredClone(doc),next=scopedCut(doc,30,60,['bgm']);
    expect(next.schemaVersion).toBe(3);expect(next.sequenceEndFrame).toBe(120);
    expect({reference:next.rippleCompletion!.reference,tracks:completionTracks(next)}).toMatchObject({reference:{trackId:'v',endFrame:90},tracks:[{trackId:'v',endFrame:90},{trackId:'a',endFrame:90},{trackId:'t',endFrame:50},{trackId:'bgm',endFrame:120}]});
    expect(lockedSnapshot(next,new Set(['bgm']))).toEqual(lockedSnapshot(doc,new Set(['bgm'])));
    expect(next.clips.filter(c=>c.trackId==='bgm')).toEqual(doc.clips.filter(c=>c.trackId==='bgm'));
    for(let f=0;f<120;f++)expect(sample(next,'bgm',f)).toEqual(sample(doc,'bgm',f));
    for(const track of ['v','a','t'])for(let f=0;f<90;f++)expect(sample(next,track,f)).toEqual(sample(doc,track,f<30?f:f+30));
    validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);
    expect(doc).toEqual(before);expect(serializeSequence(doc)).toBe(bytes);expect(next.revision).toBe(doc.revision+1);
  });
  it('allows ordinary linked AV to edit only the unprotected side with fresh split links',()=>{
    const doc=F0();doc.clips=doc.clips.filter(c=>c.trackId!=='t');
    const next=scopedCut(doc,30,60,['a','bgm']);
    expect(next.clips.filter(c=>c.trackId==='a')).toEqual(doc.clips.filter(c=>c.trackId==='a'));
    const video=next.clips.filter(c=>c.trackId==='v');expect(video.map(c=>[c.startFrame,c.durationFrames])).toEqual([[0,30],[30,60]]);
    expect(video[0]!.linkGroupId).toBe('av');expect(video[1]!.linkGroupId).not.toBe('av');
    expect(next.clips.find(c=>c.id==='a1')!.linkGroupId).toBe('av');validateSequenceDocument(next);
  });
  it('keeps hidden protected media hidden and does not fabricate empty completion contributions',()=>{
    const doc=F2(),next=scopedCut(doc,30,60,['bgm','empty']);
    expect(next.sequenceEndFrame).toBe(90);expect(next.clips.find(c=>c.id==='music')).toEqual(doc.clips.find(c=>c.id==='music'));
    expect(completionTracks(next).some(t=>t.trackId==='empty'||t.trackId==='bgm')).toBe(false);
  });
  it('preserves all tracks as an identity no-op including archive and revision',()=>{
    const doc=F0(),bytes=serializeSequence(doc);expect(scopedCut(doc,30,60,doc.tracks.map(t=>t.id))).toBe(doc);expect(serializeSequence(doc)).toBe(bytes);
  });
  it.each([undefined,[]])('keeps the legacy bytes for empty scope %j',preserveTrackIds=>{
    const doc=F0();expect(serializeSequence(applySequenceCommand(doc,{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds}))).toBe(serializeSequence(applySequenceCommand(doc,{type:'ripple-delete',startFrame:30,endFrame:60})));
  });
  it('keeps the existing window extractor and omitted archive scope on every track',()=>{
    const doc=F0(),window=extractSequenceWindow(doc,30,60),legacy=applySequenceCommand(doc,{type:'ripple-delete',startFrame:30,endFrame:60});
    expect(window.tracks).toEqual(doc.tracks);expect(window.clips).toEqual(legacy.cutArchive!.entries[0]!.clips);expect(window.clips.some(c=>c.trackId==='bgm')).toBe(true);
    for(const track of doc.tracks)for(let frame=0;frame<30;frame++)expect(sample(window,track.id,frame)).toEqual(sample(doc,track.id,frame+30));
  });
  it('allows a protected transition crossing the deleted band without changing any payload',()=>{
    const doc=F6(true),bytes=serializeSequence(doc),next=scopedCut(doc,55,65,['fixed']);
    expect(lockedSnapshot(next,new Set(['fixed']))).toEqual(lockedSnapshot(doc,new Set(['fixed'])));
    expect(next.clips.filter(c=>c.trackId==='fixed')).toEqual(doc.clips.filter(c=>c.trackId==='fixed'));expect(next.transitions).toEqual(doc.transitions);
    validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);expect(serializeSequence(doc)).toBe(bytes);
  });
  it('continues rejecting an editable transition intersection atomically',()=>{
    const doc=F6(),bytes=serializeSequence(doc);expect(()=>scopedCut(doc,55,65,['bgm'])).toThrow(expect.objectContaining({code:'TRANSITION_INTERSECTION'}));expect(serializeSequence(doc)).toBe(bytes);
  });
  it('maps editable transition join and references and permits its later removal',()=>{
    const doc=F6(),old=doc.transitions[0]!,next=scopedCut(doc,0,10,['bgm']);
    expect(next.transitions[0]).toMatchObject({...old,startFrame:old.startFrame-10,joinFrame:old.joinFrame!-10});
    const removed=applySequenceCommand(next,{type:'set-transition',joinKey:next.transitions[0]!.joinKey!,transition:null});expect(removed.transitions).toEqual([]);validateSequenceDocument(removed);
  });
  it.each([false,true])('checks scene-fade intersection only on editable tracks, protected=%s',protectedFade=>{
    const doc=applySequenceCommand(F0(),{type:'set-scene-fades',targets:[{kind:'head'}],change:{enabled:true,durationFrames:20}}),fade=doc.clips.find(c=>c.content.kind==='scene-fade')!,bytes=serializeSequence(doc);
    if(protectedFade){
      const next=scopedCut(doc,10,15,['bgm',fade.trackId]);expect(next.clips.find(c=>c.id===fade.id)).toEqual(fade);validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);
    }else expect(()=>scopedCut(doc,10,15,['bgm'])).toThrow(expect.objectContaining({code:'TRANSITION_INTERSECTION',targets:[fade.id]}));
    expect(serializeSequence(doc)).toBe(bytes);
  });
  it('updates existing completion axes once through a second scoped deletion',()=>{
    const first=scopedCut(F0(),30,60,['bgm']),bytes=serializeSequence(first),next=scopedCut(first,10,20,['bgm']);
    expect(next.rippleCompletion!.reference.endFrame).toBe(80);expect(completionTracks(next).find(t=>t.trackId==='bgm')!.endFrame).toBe(120);expect(next.sequenceEndFrame).toBe(120);
    expect(serializeSequence(first)).toBe(bytes);expect(parseSequence(serializeSequence(next))).toEqual(next);
  });
  it('matches local application with the HTTP command/session path and common lock check',()=>{
    const doc=F0(),command:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm']},local=applySequenceCommand(doc,command);
    const request=editRequest({sessionId:'s',expectedRevision:0,executionId:'cut',command});
    const remote=new SequenceSession('s',doc).execute(request).document;
    expect(serializeSequence(remote)).toBe(serializeSequence(local));expect(lockVerdict(doc,local,new Set(['bgm']))).toBeNull();
  });
});
