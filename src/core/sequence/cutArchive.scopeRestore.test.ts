import {completionTracks,scopeReference,scopeTracks} from './rippleOwnership.testView';
import {describe,expect,it} from 'vitest';
import {applySequenceCommand,previewCutRestoration,type SequenceCommand} from './commands';
import {SequenceSession} from './session';
import {effectFrameAt,type SequenceDocument} from './model';
import {F0,F1,F2,F4,F5,sample,scopedCut} from './rippleScope.fixture';
import {parseSequence,serializeSequence,sequenceContentBytes,validateSequenceDocument} from './validate';
import {resolveCutBoundary} from './cutArchive';
import {compareTime,rational as r} from './time';
import {restoreCompletionFrame} from './rippleCompletion';
import {captionLedgers} from './speedCaptionLedger';
import {lockVerdict} from '../../app/native/trackEditing/trackLock';
import {editRequest} from '../../server/sequence/editRequest';
import {planCutInsertion} from './cutInsertionPlan';

const restore=(d:SequenceDocument,range?:{startFrame:number;endFrame:number},atFrame?:number,id=d.cutArchive!.entries[0]!.id)=>applySequenceCommand(d,{type:'restore-cut',entryId:id,...(range?{range}:{}),...(atFrame===undefined?{}:{atFrame})});
const roundtrip=(d:SequenceDocument)=>{validateSequenceDocument(d);expect(serializeSequence(parseSequence(serializeSequence(d)))).toBe(serializeSequence(d));return parseSequence(serializeSequence(d));};
const unchanged=(a:SequenceDocument,b:SequenceDocument,ids=['bgm'])=>{for(const id of ids){expect(b.tracks.find(t=>t.id===id)).toEqual(a.tracks.find(t=>t.id===id));expect(b.clips.filter(c=>c.trackId===id)).toEqual(a.clips.filter(c=>c.trackId===id));expect(b.transitions.filter(t=>t.trackId===id)).toEqual(a.transitions.filter(t=>t.trackId===id));}};
const sameFrames=(a:SequenceDocument,b:SequenceDocument,tracks=['v','a','t'],count=120)=>{for(const track of tracks)for(let f=0;f<count;f++)expect(sample(b,track,f),`${track}@${f}`).toEqual(sample(a,track,f));};

describe('scoped restoration acceptance',()=>{
 it('A02 full restore and save retain every sample and protected payload',()=>{const a=F0(),cut=scopedCut(a,30,60,['bgm']),bytes=serializeSequence(cut),d=roundtrip(restore(cut));expect(d.sequenceEndFrame).toBe(120);expect(d.schemaVersion).toBe(3);expect(d.rippleCompletion).toBeDefined();expect(d.cutArchive).toBeUndefined();unchanged(a,d);sameFrames(a,d);expect(serializeSequence(cut)).toBe(bytes);});
 it('A03 partial restore keeps local scope/K on both remnants',()=>{const a=F0();let d=restore(scopedCut(a,30,60,['bgm']),{startFrame:10,endFrame:20});expect(d.rippleCompletion!.reference.endFrame).toBe(100);expect(d.sequenceEndFrame).toBe(120);expect(d.cutArchive!.entries.map(e=>scopeReference(e))).toEqual([10,10]);while(d.cutArchive?.entries.length)d=restore(roundtrip(d));sameFrames(a,d);unchanged(a,d);});
 it('A04 two cuts restore in either order with complete source/effect clocks',()=>{for(const reverse of [false,true]){const a=F0();let d=scopedCut(scopedCut(a,30,60,['bgm']),60,75,['bgm']);const ids=d.cutArchive!.entries.map(e=>e.id);if(reverse)ids.reverse();for(const id of ids)d=restore(roundtrip(d),undefined,undefined,id);sameFrames(a,d);unchanged(a,d);}});
 it('A05 differing scope/legacy bands stay separate and ambiguous legacy seams fail atomically',()=>{let d=applySequenceCommand(F0(),{type:'ripple-delete',startFrame:30,endFrame:60});d=scopedCut(d,20,40,['bgm']);const bytes=serializeSequence(d),old=d.cutArchive!.entries.find(e=>!e.rippleScope)!;expect(resolveCutBoundary(d,old).frame).toBeNull();expect(()=>restore(d,undefined,undefined,old.id)).toThrow(/境界/);expect(serializeSequence(d)).toBe(bytes);expect(d.cutArchive!.groups??[]).toEqual([]);roundtrip(restore(d,undefined,10,old.id));});
 it.each([false,true])('different positive scopes keep their own seams during restoration, reverse=%s',reverse=>{const original=F0();let d=scopedCut(scopedCut(original,100,110,['v','a','t']),20,30,['bgm']);const ids=d.cutArchive!.entries.map(e=>e.id);if(reverse)ids.reverse();for(const id of ids)d=restore(roundtrip(d),undefined,undefined,id);sameFrames(original,d,['v','a','t','bgm']);});
 it('A06 insertion at10 leaves newly added track and music untouched',()=>{const a=F0();let d=scopedCut(a,30,60,['bgm']);d=applySequenceCommand(d,{type:'add-track',track:{id:'new',kind:'audio',name:'追加',enabled:true}});d=applySequenceCommand(d,{type:'insert',clips:[{...structuredClone(a.clips.find(c=>c.id==='music')!),id:'new-clip',trackId:'new'}]});const before=structuredClone(d);d=roundtrip(restore(d,undefined,10));unchanged(before,d,['bgm','new']);for(const track of ['v','a','t'])for(let f=0;f<120;f++){const src=f<10?f:f<40?f+20:f<60?f-30:f;expect(sample(d,track,f)).toEqual(sample(a,track,src));}});
 it('A07 restores ordinary trailing whitespace with no invented clips',()=>{const a=F1(),d=roundtrip(restore(scopedCut(a,90,120,['bgm'])));expect(d.rippleCompletion!.reference.endFrame).toBe(120);expect(d.sequenceEndFrame).toBe(120);sameFrames(a,d);unchanged(a,d);});
 it('A08 hidden protected material remains hidden and empty participating track survives',()=>{const a=F2(),d=roundtrip(restore(scopedCut(a,30,60,['bgm'])));expect(d.sequenceEndFrame).toBe(120);unchanged(a,d);expect(d.tracks.some(t=>t.id==='empty')).toBe(true);sameFrames(a,d);});
 it('preview reports inserted duration when E does not grow',()=>{const cut=scopedCut(F0(),30,60,['bgm']);expect(previewCutRestoration(cut,cut.cutArchive!.entries[0]!.id)).toEqual({durationFrames:30});expect(restore(cut).sequenceEndFrame-cut.sequenceEndFrame).toBe(0);});
 it('session undo/redo and editRequest share the core result and current lock check',()=>{const before=scopedCut(F0(),30,60,['bgm']),session=new SequenceSession('restore',before),command:SequenceCommand={type:'restore-cut',entryId:before.cutArchive!.entries[0]!.id};const execute=(command:SequenceCommand|{type:'undo'|'redo'})=>session.execute(editRequest({sessionId:'restore',expectedRevision:session.revision,executionId:`op-${session.revision}`,command})).document;const next=execute(command);expect(sequenceContentBytes(next)).toBe(sequenceContentBytes(restore(before)));expect(lockVerdict(before,next,new Set(['bgm']))).toBeNull();expect(lockVerdict(before,next,new Set(['v']))).toContain('ロック');expect(sequenceContentBytes(execute({type:'undo'}))).toBe(sequenceContentBytes(before));expect(sequenceContentBytes(execute({type:'redo'}))).toBe(sequenceContentBytes(next));});
 it.each([[120,150],[100,130]])('ordinary F%s with P100 D30 I110 K20 yields %s', (f,want)=>{expect(restoreCompletionFrame(f,100,30,110,20)).toBe(want);expect(restoreCompletionFrame(120,120,30,120,0)).toBe(120);});
 it('projects saved K10 at2x to Kp5 before inserting at120 (floor125)',()=>{let d=scopedCut(F4(r(1)),100,110,['bgm']);expect(scopeReference(d.cutArchive!.entries[0]!)).toBe(10);d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});d=roundtrip(restore(d,undefined,120));expect(d.rippleCompletion!.reference.endFrame).toBe(125);expect(d.sequenceEndFrame).toBe(125);});
 it('projects independent audio/caption saved floors on their own fixed clock',()=>{const a=applySequenceCommand(F4(r(1)),{type:'move',clipIds:['v1'],deltaFrames:1,linked:false});let d=scopedCut(a,30,60,['bgm']);d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});d=restore(d,undefined,120);expect(completionTracks(d).find(t=>t.trackId==='a')!.endFrame).toBe(150);expect(completionTracks(d).find(t=>t.trackId==='t')!.endFrame).toBe(150);roundtrip(d);});
 it('keeps current live content edits instead of restoring old live payloads',()=>{let d=scopedCut(F0(),30,60,['bgm']);const caption=d.clips.find(c=>c.trackId==='t')!;d=applySequenceCommand(d,{type:'update-clip',clipId:caption.id,patch:{content:{kind:'telop',data:{text:'後の編集'}}}});const before=d.clips.find(c=>c.id===caption.id)!;d=restore(d);expect(d.clips.find(c=>c.id===caption.id)!.content).toEqual(before.content);expect(d.clips.filter(c=>c.content.kind==='telop').some(c=>c.content.kind==='telop'&&c.content.data.text==='確認')).toBe(true);});
 it('recreates an archived participating empty track removed from the live document',()=>{let d=scopedCut(F2(),30,60,['bgm']);d=applySequenceCommand(d,{type:'remove-track',trackId:'empty'});expect(d.tracks.some(t=>t.id==='empty')).toBe(false);d=restore(d);expect(d.tracks.find(t=>t.id==='empty')).toEqual(F2().tracks.find(t=>t.id==='empty'));roundtrip(d);});
 it('recreates a removed caption track and only its archived samples',()=>{const original=F0();let d=scopedCut(original,30,60,['bgm']);d=applySequenceCommand(d,{type:'delete',clipIds:d.clips.filter(c=>c.trackId==='t').map(c=>c.id),linked:false});d=applySequenceCommand(d,{type:'remove-track',trackId:'t'});d=roundtrip(restore(d));expect(d.tracks.find(t=>t.id==='t')).toEqual(original.tracks.find(t=>t.id==='t'));expect(d.clips.filter(c=>c.trackId==='t')).toHaveLength(1);for(let f=30;f<60;f++)expect(sample(d,'t',f)).toEqual(sample(original,'t',f));expect(sample(d,'t',20)).toEqual([]);});
 it.each([false,true])('free notes use the main axis when E remains fixed, protectedMain=%s',protectedMain=>{let d=applySequenceCommand(F0(),{type:'add-edit-note',text:'確認',frame:75,at:'2026-11-15T00:00:00.000Z'});delete d.editNotes![0]!.anchor;d.editNotes![0]!.resolution='frame-only';d=scopedCut(d,30,60,protectedMain?['v','bgm']:['bgm']);expect(d.editNotes![0]!.frame).toBe(protectedMain?75:45);d=restore(d);expect(d.editNotes![0]!.frame).toBe(75);});
 it('free notes follow the current main axis after it moves to a new nonparticipating track',()=>{let d=applySequenceCommand(F0(),{type:'add-edit-note',text:'確認',frame:75,at:'2026-11-15T00:00:00.000Z'});delete d.editNotes![0]!.anchor;d.editNotes![0]!.resolution='frame-only';d=scopedCut(d,30,60,['bgm']);d=applySequenceCommand(d,{type:'add-track',track:{id:'new',kind:'visual',name:'新主映像',enabled:true}});const clip=structuredClone(F0().clips[0]!);delete clip.linkGroupId;d=applySequenceCommand(d,{type:'insert',clips:[{...clip,id:'new-main',trackId:'new'}]});d=applySequenceCommand(d,{type:'set-main-tracks',main:{videoTrackId:'new',audioTrackId:'a'}});const before=structuredClone(d);d=restore(d);expect(d.editNotes![0]!.frame).toBe(45);unchanged(before,d,['new','bgm']);});
 it('ordinary links across scope do not pull music into the insertion component',()=>{let d=scopedCut(F0(),30,60,['bgm']);d.clips.find(c=>c.trackId==='bgm')!.linkGroupId=d.clips.find(c=>c.trackId==='v')!.linkGroupId;validateSequenceDocument(d);const before=structuredClone(d);d=restore(d);unchanged(before,d);});
 it('computes linked components inside scope even if protected music is the first link witness',()=>{const current=F0(),joined=structuredClone(current),music=joined.clips.find(c=>c.id==='music')!;music.linkGroupId='av';joined.clips=[music,...joined.clips.filter(c=>c!==music)];joined.clips.push(...current.clips.filter(c=>c.trackId==='v'||c.trackId==='a').map(c=>({...structuredClone(c),id:`saved-${c.id}`,startFrame:200,durationFrames:c.trackId==='v'?10:20})));const p=planCutInsertion(current,joined,new Set(['saved-v1','saved-a1']),200,10,10,()=> 'unused',undefined,undefined,new Set(['v','a']));expect(p.shifts.get('v')).toBe(20);expect(p.shifts.get('a')).toBe(20);expect(p.shifts.get('bgm')).toBe(0);});
 it('restores main samples while preserving an independent provider ledger and operation fields',()=>{const original=applySequenceCommand(F4(r(1)),{type:'move',clipIds:['v1'],deltaFrames:1,linked:false}),d=roundtrip(restore(scopedCut(original,30,60,['a','t','bgm'])));unchanged(original,d,['a','t','bgm']);sameFrames(original,d,['v'],121);});
 it('rejects a new protected source dependency atomically before consuming the archive',()=>{let d=scopedCut(F0(),30,60,['bgm']);const saved=structuredClone(d.clips.find(c=>c.trackId==='t'&&c.startFrame===30)!);d=applySequenceCommand(d,{type:'add-track',track:{id:'new',kind:'visual',name:'追加字幕',enabled:true}});d=applySequenceCommand(d,{type:'insert',clips:[{...saved,id:'new-caption',trackId:'new'}]});const bytes=serializeSequence(d),session=new SequenceSession('blocked',d),command:SequenceCommand={type:'restore-cut',entryId:d.cutArchive!.entries[0]!.id};expect(()=>restore(d)).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));expect(()=>session.execute({sessionId:'blocked',expectedRevision:d.revision,executionId:'blocked',command})).toThrow();expect(session.canUndo).toBe(false);expect(serializeSequence(session.document)).toBe(bytes);expect(serializeSequence(d)).toBe(bytes);});
 it.each([150,180])('keeps editable hidden suffix samples through frame%s',end=>{const a=F0();for(const c of a.clips.filter(c=>c.trackId==='v'||c.trackId==='a'))c.durationFrames=end;const d=roundtrip(restore(scopedCut(a,30,60,['bgm'])));expect(d.sequenceEndFrame).toBe(120);sameFrames(a,d,['v','a'],end);});
 it.each(['caption','video'] as const)('restores a saved hidden %s boundary on one fixed track axis',kind=>{
  const original=F0(),caption=original.clips.find(c=>c.trackId==='t')!;delete caption.anchor;
  if(kind==='video')caption.content={kind:'video',assetId:'media',streamIndex:0,sourceIn:r(0),rate:r(1)};
  let input=scopedCut(original,30,60,['bgm']);for(const c of input.clips.filter(c=>c.trackId==='t'))c.startFrame+=120;
  input=roundtrip(input);const bytes=serializeSequence(input),entry=input.cutArchive!.entries[0]!;
  expect(input.schemaVersion).toBe(3);expect(input.sequenceEndFrame).toBe(120);
  expect(completionTracks(input).find(t=>t.trackId==='t')!.endFrame).toBe(50);
  expect(scopeTracks(entry).find(t=>t.trackId==='t')!.floorFrames).toBe(30);
  expect(resolveCutBoundary(input,entry).frame).toBe(30);
  const d=restore(input),pieces=d.clips.filter(c=>c.trackId==='t').sort((a,b)=>a.startFrame-b.startFrame);
  // P150 / D30 / I150: the saved K30 ends at180. The live tail is
  // shifted to180..200 without promoting its hidden end into ordinary F.
  expect(pieces.map(c=>[c.startFrame,c.durationFrames,effectFrameAt(c,c.startFrame),effectFrameAt(c,c.startFrame+c.durationFrames)])).toEqual([
   [140,10,r(0),r(10)],[150,30,r(10),r(40)],[180,20,r(40),r(60)],
  ]);
  expect(completionTracks(d).find(t=>t.trackId==='t')!.endFrame).toBe(pieces[1]!.startFrame+30);
  expect(d.sequenceEndFrame).toBe(180);expect(d.rippleCompletion!.reference.endFrame).toBe(120);expect(d.cutArchive).toBeUndefined();
  for(const result of [d,roundtrip(d)]){
   for(let f=140;f<200;f++)expect(sample(result,'t',f),`t@${f}`).toEqual(sample(original,'t',f-120));
   sameFrames(original,result,['v','a']);unchanged(input,result);
  }
  expect(serializeSequence(input)).toBe(bytes);
 });
 it.each(['scoped','legacy'] as const)('%s hidden placement stays fixed when completion changes E',mode=>{
  const current=F0(),prefix=current.clips.find(c=>c.trackId==='t')!;delete prefix.anchor;prefix.startFrame=140;prefix.durationFrames=10;
  const suffix={...structuredClone(prefix),id:'suffix',startFrame:150,durationFrames:20};current.clips.push(suffix);
  const joined=structuredClone(current);joined.clips.push({...structuredClone(prefix),id:'saved',startFrame:200,durationFrames:30});
  const plan=planCutInsertion(current,joined,new Set(['saved']),200,30,30,()=> 'unused',track=>track==='t'?150:30,undefined,mode==='scoped'?new Set(['v','a','t']):undefined);
  const insertion=mode==='scoped'?150:180,prefixStart=mode==='scoped'?140:170,suffixStart=mode==='scoped'?180:210;
  for(const complete of [false,true]){
   if(complete)plan.complete(insertion+30);
   expect(plan.points.get('t')).toBe(150);expect(plan.shifts.get('t')).toBe(30);expect(plan.insertionPoint('t')).toBe(insertion);
   expect(plan.mapFrame(140,'t')).toBe(prefixStart);expect(plan.mapFrame(150,'t')).toBe(suffixStart);
  }
  expect(plan.sequenceEndFrame).toBe(insertion+30);
 });
 it('keeps a legal linked saved position distinct from the live split point after completion',()=>{
  const current=F0(),joined=structuredClone(current);
  joined.clips.push(...current.clips.filter(c=>c.trackId==='v'||c.trackId==='a').map(c=>({...structuredClone(c),id:`saved-${c.id}`,startFrame:200,durationFrames:30})));
  const plan=planCutInsertion(current,joined,new Set(['saved-v1','saved-a1']),200,30,30,()=> 'unused',track=>track==='v'?100:110,undefined,new Set(['v','a','t']));
  expect(plan.points.get('v')).toBe(100);expect(plan.points.get('a')).toBe(110);
  expect(plan.insertionPoint('v')).toBe(110);expect(plan.insertionPoint('a')).toBe(110);
  const floor=restoreCompletionFrame(120,plan.points.get('v')!,plan.shifts.get('v')!,plan.insertionPoint('v'),30);
  plan.complete(floor);expect(plan.insertionPoint('v')).toBe(110);
  expect(plan.mapFrame(100,'v')).toBeGreaterThanOrEqual(plan.insertionPoint('v')+30);
 });
 it('keeps hidden partial remnants on their saved boundaries through completion and reload',()=>{
  const original=F0();delete original.clips.find(c=>c.trackId==='t')!.anchor;
  let input=scopedCut(original,30,60,['bgm']);for(const c of input.clips.filter(c=>c.trackId==='t'))c.startFrame+=120;
  input=roundtrip(input);const bytes=serializeSequence(input);let d=roundtrip(restore(input,{startFrame:10,endFrame:20}));
  expect(d.sequenceEndFrame).toBe(160);expect(completionTracks(d).find(t=>t.trackId==='t')!.endFrame).toBe(160);
  expect(d.clips.filter(c=>c.trackId==='t').sort((a,b)=>a.startFrame-b.startFrame).map(c=>[c.startFrame,c.durationFrames,effectFrameAt(c,c.startFrame)])).toEqual([[140,10,r(0)],[150,10,r(20)],[160,20,r(40)]]);
  expect(d.cutArchive!.entries.map(e=>scopeTracks(e).find(t=>t.trackId==='t')!.floorFrames)).toEqual([10,10]);
  while(d.cutArchive?.entries.length)d=roundtrip(restore(d));
  expect(d.sequenceEndFrame).toBe(180);expect(completionTracks(d).find(t=>t.trackId==='t')!.endFrame).toBe(180);
  for(let f=140;f<200;f++)expect(sample(d,'t',f)).toEqual(sample(original,'t',f-120));
  sameFrames(original,d,['v','a']);unchanged(input,d);expect(serializeSequence(input)).toBe(bytes);
 });
 it('explicit at10 places a hidden saved band on the requested axis and shifts surviving samples once',()=>{
  const original=F0();delete original.clips.find(c=>c.trackId==='t')!.anchor;
  let input=scopedCut(original,30,60,['bgm']);for(const c of input.clips.filter(c=>c.trackId==='t'))c.startFrame+=120;
  input=roundtrip(input);const bytes=serializeSequence(input),d=roundtrip(restore(input,undefined,10));
  expect(d.sequenceEndFrame).toBe(120);expect(completionTracks(d).find(t=>t.trackId==='t')!.endFrame).toBe(80);
  for(let f=10;f<40;f++)expect(sample(d,'t',f)).toEqual(sample(original,'t',f+20));
  for(let f=170;f<180;f++)expect(sample(d,'t',f)).toEqual(sample(original,'t',f-150));
  for(let f=180;f<200;f++)expect(sample(d,'t',f)).toEqual(sample(original,'t',f-120));
  unchanged(input,d);expect(serializeSequence(input)).toBe(bytes);
 });
 it('keeps a generated fixed-exposure destination participating across partial remnants',()=>{const original=F0();delete original.clips.find(c=>c.trackId==='t')!.anchor;let d=applySequenceCommand(original,{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]});d=scopedCut(d,30,60,['bgm']);d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});d=applySequenceCommand(d,{type:'delete',clipIds:d.clips.filter(c=>c.content.kind==='telop').map(c=>c.id),linked:false});const right=d.clips.find(c=>c.speed?.kind==='main'&&c.startFrame===15)!;d=applySequenceCommand(d,{type:'move',clipIds:[right.id],deltaFrames:0,trackId:'t',linked:true});d=restore(d,{startFrame:10,endFrame:20},15);while(d.cutArchive?.entries.length)d=restore(roundtrip(d));const captions=d.clips.filter(c=>c.content.kind==='telop');expect(new Set(captions.map(c=>c.trackId)).size).toBe(1);expect(captions.reduce((n,c)=>n+c.durationFrames,0)).toBe(30);unchanged(original,d);roundtrip(d);});
 it.each([['registered',()=>F4(r(1))],['own',F5]] as const)('%s full, partial, and at10 restore preserve source/effect samples',(_name,make)=>{for(const mode of ['full','partial','at10']){const original=make();let d=restore(scopedCut(original,30,60,['bgm']),mode==='partial'?{startFrame:10,endFrame:20}:undefined,mode==='at10'?10:undefined);while(d.cutArchive?.entries.length)d=restore(roundtrip(d));unchanged(original,d);if(mode!=='at10')sameFrames(original,d,make===F5?['v','a','t','own']:['v','a','t'],original.sequenceEndFrame);else for(const track of ['v','a','t',...(make===F5?['own']:[])])for(let f=0;f<original.sequenceEndFrame;f++){const src=f<10?f:f<40?f+20:f<60?f-30:f;expect(sample(d,track,f)).toEqual(sample(original,track,src));}roundtrip(d);}});
 it.each(['before','after'] as const)('global speed %s full/partial/at10 restore preserves all samples and caption intent',order=>{for(const mode of ['full','partial','at10']){const original=F4(r(1)),expected=applySequenceCommand(original,{type:'set-native-global-speed',rate:r(2)});let d=scopedCut(original,30,60,['bgm']);if(order==='before')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});d=restore(roundtrip(d),mode==='partial'?{startFrame:10,endFrame:20}:undefined,mode==='at10'?(order==='before'?5:10):undefined);while(d.cutArchive?.entries.length)d=restore(roundtrip(d));if(order==='after')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});for(const track of ['v','a','t'])for(let f=0;f<60;f++){const src=mode!=='at10'?f:f<5?f:f<20?f+10:f<30?f-15:f;expect(sample(d,track,f)).toEqual(sample(expected,track,src));}unchanged(original,d);const ledgers=captionLedgers(d);expect(ledgers.length).toBeGreaterThan(0);for(const l of ledgers)expect(l.parts.length).toBeGreaterThan(0);d=applySequenceCommand(roundtrip(d),{type:'set-native-global-speed',rate:r(1)});for(const track of ['v','a','t'])for(let f=0;f<120;f++){const src=mode!=='at10'?f:f<10?f:f<40?f+20:f<60?f-30:f;expect(sample(d,track,f)).toEqual(sample(original,track,src));}roundtrip(d);}});
 it.each(['before','after'] as const)('F5 own exposure with global speed %s restoration uses per-track insertion lengths',order=>{for(const mode of ['full','partial','at10']){let original=applySequenceCommand(F5(),{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]});original=applySequenceCommand(original,{type:'upgrade-native-speed'});original=applySequenceCommand(original,{type:'upgrade-native-speed-operations'});const expected=applySequenceCommand(original,{type:'set-native-global-speed',rate:r(2)});let d=scopedCut(original,30,60,['bgm']);if(order==='before')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});const at=mode==='at10'?(order==='before'?5:10):undefined;d=restore(roundtrip(d),mode==='partial'?{startFrame:10,endFrame:20}:undefined,at);while(d.cutArchive?.entries.length)d=restore(roundtrip(d));if(order==='after')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});unchanged(original,d);expect(d.sequenceEndFrame).toBe(150);for(const track of ['v','a','t'])for(let f=0;f<60;f++){const src=at===undefined?f:f<5?f:f<20?f+10:f<30?f-15:f;expect(sample(d,track,f)).toEqual(sample(expected,track,src));}for(let f=0;f<150;f++){const src=at===undefined?f:f<at?f:f<at+30?30+f-at:f<60?f-30:f;expect(sample(d,'own',f)).toEqual(sample(original,'own',src));}expect(captionLedgers(d).length).toBeGreaterThan(0);roundtrip(d);}});
 it.each(['before','after'] as const)('caption ledger source intervals and clocks survive partial restore with speed %s',order=>{
  const original=F4(r(1));let d=scopedCut(original,30,60,['bgm']);if(order==='before')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});
  d=restore(d,{startFrame:10,endFrame:20});while(d.cutArchive?.entries.length)d=restore(roundtrip(d));if(order==='after')d=applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)});
  const ledgers=captionLedgers(d),expected=captionLedgers(original)[0]!;
  for(const ledger of ledgers){expect({role:ledger.role,sourceOrigin:ledger.sourceOrigin,clock:ledger.clock,keyframeClock:ledger.keyframeClock,content:ledger.template.content}).toEqual({role:expected.role,sourceOrigin:expected.sourceOrigin,clock:expected.clock,keyframeClock:expected.keyframeClock,content:expected.template.content});for(const p of ledger.parts)expect(d.clips.some(c=>c.id===p.providerId)).toBe(true);}
  const intervals=(input:ReturnType<typeof captionLedgers>)=>{const spans=input.flatMap(l=>l.parts.map(p=>({start:p.intentStart,end:p.intentEnd}))).sort((a,b)=>compareTime(a.start,b.start)),merged:typeof spans=[];for(const span of spans){const last=merged.at(-1);if(last&&compareTime(last.end,span.start)>=0){if(compareTime(last.end,span.end)<0)last.end=span.end;}else merged.push({...span});}return merged;};
  expect(intervals(ledgers)).toEqual(intervals([expected]));const saved=roundtrip(d);expect(captionLedgers(saved)).toEqual(ledgers);
 });
});
