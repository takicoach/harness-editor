import {describe,expect,it} from 'vitest';
import {applySequenceCommand,type SequenceCommand} from './commands';
import {clipEnd,type SequenceDocument} from './model';
import {rational as r} from './time';
import {parseSequence,serializeSequence,validateSequenceDocument,sequenceContentBytes} from './validate';
import {F0,F4,F5,F7,sample,scopedCut} from './rippleScope.fixture';
import {lockedSnapshot,lockVerdict} from '../../app/native/trackEditing/trackLock';
import {captionLedgers,materializeSpeedCaptions,speedProjectionForDocument} from './speedCaptionLedger';
import {operationBasis} from './speedOperationBasis';
import {projectNativeSpeedMedia} from './speedMediaProjection';
import {SequenceSession} from './session';
import {editRequest} from '../../server/sequence/editRequest';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';

const on=(d:SequenceDocument,track:string)=>d.clips.filter(c=>c.trackId===track);
function saved(d:SequenceDocument){validateSequenceDocument(d);const bytes=serializeSequence(d),next=parseSequence(bytes);expect(serializeSequence(next)).toBe(bytes);return next;}
function protectedSame(a:SequenceDocument,b:SequenceDocument,tracks:string[]){
 expect(lockedSnapshot(b,new Set(tracks))).toEqual(lockedSnapshot(a,new Set(tracks)));
 for(const track of tracks)expect(on(b,track)).toEqual(on(a,track));
}
function cut(d:SequenceDocument,start:number,end:number,tracks:string[]){const bytes=serializeSequence(d),next=scopedCut(d,start,end,tracks);expect(serializeSequence(d)).toBe(bytes);return saved(next);}
function rejected(d:SequenceDocument,command:SequenceCommand,message?:RegExp){
 const bytes=serializeSequence(d),session=new SequenceSession('scope-speed',d);
 expect(()=>applySequenceCommand(d,command)).toThrow(message);
 if(command.type==='ripple-delete'&&command.preserveTrackIds?.length)expect(()=>applySequenceCommand(d,command)).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));
 expect(()=>session.execute({sessionId:'scope-speed',expectedRevision:d.revision,executionId:'rejected',command})).toThrow(message);
 expect(serializeSequence(d)).toBe(bytes);expect(serializeSequence(session.document)).toBe(bytes);expect(session.canUndo).toBe(false);
}

describe('scoped speed source/effect and saved intent',()=>{
 it.each([F4,F7])('matches editRequest/session and the common lock check for a speed document',make=>{
  const before=make(),signed=before.id==='ripple-scope'&&before.fps.num===1,tracks=signed?['v','a']:['bgm'];
  const command:SequenceCommand={type:'ripple-delete',startFrame:signed?0:30,endFrame:signed?1:60,preserveTrackIds:tracks};
  const local=applySequenceCommand(before,command),request=editRequest({sessionId:'s',expectedRevision:before.revision,executionId:'cut',command});
  const remote=new SequenceSession('s',before).execute(request).document;expect(serializeSequence(remote)).toBe(serializeSequence(local));expect(lockVerdict(before,local,new Set(tracks))).toBeNull();
 });
 it.each([undefined,[]])('retains legacy speed bytes for empty scope %j',preserveTrackIds=>{
  const before=F4(r(1));expect(serializeSequence(applySequenceCommand(before,{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds}))).toBe(serializeSequence(applySequenceCommand(before,{type:'ripple-delete',startFrame:30,endFrame:60})));
 });
 it('keeps an all-protected speed document as the same no-op with no history',()=>{
  const before=F4(r(1)),command:SequenceCommand={type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:before.tracks.map(t=>t.id)},bytes=serializeSequence(before);
  expect(applySequenceCommand(before,command)).toBe(before);expect(serializeSequence(before)).toBe(bytes);
  const session=new SequenceSession('noop',before),result=session.execute({sessionId:'noop',expectedRevision:before.revision,executionId:'noop',command});
  expect(serializeSequence(result.document)).toBe(bytes);expect(session.canUndo).toBe(false);
 });
 it.each([r(1,2),r(2)])('cuts30..60 at %j with every surviving frame and fixed music intact',rate=>{
  const before=F4(rate),next=cut(before,30,60,['bgm']);protectedSame(before,next,['bgm']);
  for(const track of ['v','a','t'])for(let f=0;f<next.sequenceEndFrame;f++)expect(sample(next,track,f)).toEqual(sample(before,track,f<30?f:f+30));
  expect(materializeSpeedCaptions(next)).toEqual(next.clips.filter(c=>c.anchor?.kind==='source'));
  expect(operationBasis(next)!.order.filter(id=>next.clips.some(c=>c.id===id))).toEqual(next.clips.map(c=>c.id));
 });
 it.each(['global','override'] as const)('delete then %s2/reset retains ledger intent and fixed music',kind=>{
  const original=F4(r(1)),d=cut(original,30,60,['bgm']),bytes=sequenceContentBytes(d);
  const command:SequenceCommand=kind==='global'?{type:'set-native-global-speed',rate:r(2)}:{type:'set-native-main-speed',clipId:'v1',rate:r(2)};
  const changed=saved(applySequenceCommand(d,command));protectedSame(original,changed,['bgm']);
  const reset=saved(applySequenceCommand(changed,kind==='global'?{type:'set-native-global-speed',rate:r(1)}:{type:'reset-native-main-speed',clipId:'v1'}));
  expect(sequenceContentBytes(reset)).toBe(bytes);expect(captionLedgers(reset)).toEqual(captionLedgers(d));protectedSame(original,reset,['bgm']);
 });
 it('keeps own registration, clocks and floor120 while ordinary tracks lose30',()=>{
  const before=F5(),d=cut(before,30,60,['own','bgm']);protectedSame(before,d,['own','bgm']);
  expect(d.insertOwnSpeed!.endFloor).toBe(120);expect(d.sequenceEndFrame).toBe(150);
  for(const track of ['v','a','t'])for(let f=0;f<120;f++)expect(sample(d,track,f)).toEqual(sample(before,track,f<30?f:f+30));
 });
 it('rejects a protected main-audio role/link change atomically',()=>{
  const d=F4(r(1));rejected(d,{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['a','t']},/時間編集しない段/);
 });
 it('distinguishes legacy protected-owner upgrade from a dependency change',()=>{
  const d=F4(r(1),true);rejected(d,{type:'ripple-delete',startFrame:100,endFrame:110,preserveTrackIds:['v','a','t']},/旧.*速度|速度.*昇格/);
 });
 it('explicitly upgraded protected owners allow an unrelated music cut',()=>{
  let before=F4(r(1),true);before=applySequenceCommand(before,{type:'upgrade-native-speed'});
  const d=cut(before,100,110,['v','a','t']);protectedSame(before,d,['v','a','t']);
 });
 it('retains nonzero speed origin when only unregistered music changes',()=>{
  const raw=F0();raw.clips=raw.clips.filter(c=>c.trackId!=='t');
  for(const c of raw.clips.filter(c=>c.trackId==='v'||c.trackId==='a')){c.startFrame=10;c.durationFrames=110;}
  let before=applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]});
  before=applySequenceCommand(before,{type:'upgrade-native-speed'});
  const d=cut(before,100,110,['v','a']);protectedSame(before,d,['v','a']);expect(d.speed!.originFrame).toBe(10);
 });
 it('keeps a protected operation carrier when all reserved identities remain unchanged',()=>{
  const before=F4(r(1)),d=cut(before,100,120,['v','a','t']);protectedSame(before,d,['v','a','t']);
  expect(operationBasis(d)).toEqual(operationBasis(before));
 });
 it('rejects a protected operation carrier when a split needs new reserved identities',()=>{
  rejected(F4(r(1)),{type:'ripple-delete',startFrame:100,endFrame:110,preserveTrackIds:['v','a','t']},/時間編集しない段/);
 });
 it('keeps an independent protected provider ledger/baseline and its source caption',()=>{
  const before=applySequenceCommand(F4(r(1)),{type:'move',clipIds:['v1'],deltaFrames:1,linked:false});
  expect(before.clips.find(c=>c.id==='a1')!.speed!.kind).toBe('independent-audio');
  const d=cut(before,30,60,['a','t','bgm']);protectedSame(before,d,['a','t','bgm']);
  const faster=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)}));protectedSame(before,faster,['a','t','bgm']);
 });
 it('does not rebaseline an untouched independent owner outside the cut even when it is editable',()=>{
  let before=applySequenceCommand(F4(r(1)),{type:'move',clipIds:['v1'],deltaFrames:1,linked:false});
  before=applySequenceCommand(before,{type:'trim',clipId:'a1',edge:'end',frame:60,linked:false});
  const d=cut(before,90,100,['bgm']);expect(on(d,'a')).toEqual(on(before,'a'));expect(on(d,'t')).toEqual(on(before,'t'));
 });
 it.each([false,true])('retains an untouched main and main-audio historical baseline when another main is cut (split owner %s)',splitOwner=>{
  const raw=F0();raw.sequenceEndFrame=240;
  if(splitOwner)for(const [i,c] of raw.clips.entries())c.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],keyframeClock:{offset:r(-7-i,3),rate:r(i+2,3),duration:r(500)}};
  const second=structuredClone(raw.clips.find(c=>c.id==='v1')!);second.id='v2';second.startFrame=120;delete second.linkGroupId;raw.clips.push(second);
  let before=applySequenceCommand(applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1','v2'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]}),{type:'upgrade-native-speed-operations'});
  if(splitOwner)before=applySequenceCommand(before,{type:'split',clipIds:['v1'],frame:60,linked:true});
  const input=serializeSequence(before),d=cut(before,150,180,['bgm']);
  const speed=(doc:SequenceDocument,id:string)=>{const {operationBasis:_,...basis}=doc.clips.find(c=>c.id===id)!.speed!;return basis;};
  for(const c of before.clips.filter(c=>c.speed&&c.startFrame<120))expect(speed(d,c.id)).toEqual(speed(before,c.id));
  const ledger=captionLedgers(before)[0]!,snapshot=(doc:SequenceDocument)=>doc.clips.flatMap(c=>c.speed?.captionBaselines??[]).find(s=>s.key===ledger.baselineProjection.snapshotKey);
  expect(captionLedgers(d)).toEqual(captionLedgers(before));expect(snapshot(d)).toEqual(snapshot(before));
  expect(operationBasis(d)!.order).not.toEqual(operationBasis(before)!.order);
  expect(d.clips.find(c=>c.id==='v2')!.speed).not.toEqual(before.clips.find(c=>c.id==='v2')!.speed);
  for(const track of ['v','a','t'])for(let f=0;f<120;f++)expect(sample(d,track,f)).toEqual(sample(before,track,f));
  for(let f=120;f<210;f++)expect(sample(d,'v',f)).toEqual(sample(before,'v',f<150?f:f+30));
  expect(serializeSequence(before)).toBe(input);expect(before.sequenceEndFrame).toBe(240);expect(d.sequenceEndFrame).toBe(210);protectedSame(before,d,['bgm']);
  const fast=saved(applySequenceCommand(saved(d),{type:'set-native-global-speed',rate:r(2)}));expect(fast.sequenceEndFrame).toBe(120);protectedSame(before,fast,['bgm']);
  const reset=saved(applySequenceCommand(fast,{type:'set-native-global-speed',rate:r(1)}));expect(reset.sequenceEndFrame).toBe(210);expect(sequenceContentBytes(reset)).toBe(sequenceContentBytes(d));
 });
 it.each([120,100])('retains a trimmed owner offset, extent and caption history when a later main is cut (end %s)',end=>{
  const raw=F0();raw.sequenceEndFrame=240;
  for(const [i,c] of raw.clips.entries())c.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],keyframeClock:{offset:r(-7-i,3),rate:r(i+2,3),duration:r(500)}};
  const second=structuredClone(raw.clips.find(c=>c.id==='v1')!);second.id='v2';second.startFrame=120;delete second.linkGroupId;raw.clips.push(second);
  let before=applySequenceCommand(applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1','v2'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]}),{type:'upgrade-native-speed-operations'});
  before=applySequenceCommand(before,{type:'trim',clipId:'v1',edge:'start',frame:10,linked:true});
  if(end!==120)before=applySequenceCommand(before,{type:'trim',clipId:'v1',edge:'end',frame:end,linked:true});
  expect(before.clips.find(c=>c.id==='v1')!.speed).toMatchObject({evaluationOwnerId:'v1',projectionOffset:r(10),projectionExtent:r(120)});
  const text=before.clips.find(c=>c.id==='t1'),ledger=captionLedgers(before).find(l=>l.captionId==='t1');
  expect(text).toBeDefined();expect(ledger).toBeDefined();
  const snapshot=(doc:SequenceDocument)=>doc.clips.flatMap(c=>c.speed?.captionBaselines??[]).find(s=>s.key===ledger!.baselineProjection.snapshotKey);
  expect(snapshot(before)).toBeDefined();
  const input=serializeSequence(before),d=cut(before,150,180,['bgm']);
  expect.soft(d.clips.find(c=>c.id==='t1')).toEqual(text);
  expect.soft(captionLedgers(d)).toEqual(captionLedgers(before));
  const speed=(doc:SequenceDocument,id:string)=>{const {operationBasis:_,...basis}=doc.clips.find(c=>c.id===id)!.speed!;return basis;};
  for(const id of ['v1','a1'])expect.soft(speed(d,id)).toEqual(speed(before,id));
  expect.soft(snapshot(d)).toEqual(snapshot(before));
  expect(d.clips.find(c=>c.id==='v2')!.speed).not.toEqual(before.clips.find(c=>c.id==='v2')!.speed);
  for(const track of ['v','a','t'])for(let f=0;f<120;f++)expect.soft(sample(d,track,f)).toEqual(sample(before,track,f));
  for(let f=120;f<210;f++)expect(sample(d,'v',f)).toEqual(sample(before,'v',f<150?f:f+30));
  const reload=saved(d);expect.soft(reload.clips.find(c=>c.id==='t1')).toEqual(text);expect.soft(captionLedgers(reload)).toEqual(captionLedgers(before));
  const fast=saved(applySequenceCommand(reload,{type:'set-native-global-speed',rate:r(2)}));
  for(const track of ['v','a','t'])for(let f=0;f<105;f++){
   const reference=sample(d,track,f*2),actual=sample(fast,track,f);
   expect.soft(actual.map(c=>c.source)).toEqual(reference.map(c=>c.source));
  }
  const reset=saved(applySequenceCommand(fast,{type:'set-native-global-speed',rate:r(1)}));
  expect(sequenceContentBytes(reset)).toBe(sequenceContentBytes(d));expect(captionLedgers(reset)).toEqual(captionLedgers(d));
  expect([before.sequenceEndFrame,d.sequenceEndFrame,fast.sequenceEndFrame,reset.sequenceEndFrame]).toEqual([240,210,120,210]);
  expect(serializeSequence(before)).toBe(input);protectedSame(before,d,['bgm']);protectedSame(before,fast,['bgm']);
 });
 it('updates the edited main caption while retaining the untouched owner historical snapshot',()=>{
  const raw=F0();raw.sequenceEndFrame=240;
  for(const [i,c] of raw.clips.entries())c.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],keyframeClock:{offset:r(-7-i,3),rate:r(i+2,3),duration:r(500)}};
  const second=structuredClone(raw.clips.find(c=>c.id==='v1')!);second.id='v2';second.startFrame=120;delete second.linkGroupId;raw.clips.push(second);
  const text=structuredClone(raw.clips.find(c=>c.id==='t1')!);text.id='t2';text.startFrame=140;text.anchor={kind:'source',role:'visual',sourceAssetId:'media',clipOccurrenceId:'v2',sourceStart:r(2,3),sourceEnd:r(8,3)};raw.clips.push(text);
  const before=applySequenceCommand(applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1','v2'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]}),{type:'upgrade-native-speed-operations'});
  const input=serializeSequence(before),d=cut(before,150,180,['bgm']),old=captionLedgers(before),ledgers=captionLedgers(d);
  const untouched=old.find(l=>l.captionId==='t1')!,edited=ledgers.find(l=>l.captionId==='t2')!;
  expect(ledgers.find(l=>l.captionId==='t1')).toEqual(untouched);
  const snapshot=(doc:SequenceDocument)=>doc.clips.flatMap(c=>c.speed?.captionBaselines??[]).find(s=>s.key===untouched.baselineProjection.snapshotKey);
  expect(snapshot(d)).toEqual(snapshot(before));
  const media=(doc:SequenceDocument)=>{const {operationBasis:_,captionBaselines:__,...basis}=doc.clips.find(c=>c.id==='v1')!.speed!;return basis;};
  expect(media(d)).toEqual(media(before));expect(d.clips.find(c=>c.id==='a1')!.speed).toEqual(before.clips.find(c=>c.id==='a1')!.speed);
  expect(edited.baselineProjection.snapshotKey).not.toBe(old.find(l=>l.captionId==='t2')!.baselineProjection.snapshotKey);
  expect(edited.parts.map(p=>[p.intentStart,p.intentEnd])).toEqual([[r(2,3),r(1)],[r(2),r(8,3)]]);
  expect(edited.baselineProjection.parts.map(p=>[p.startFrame,p.endFrame])).toEqual([[140,150],[150,170]]);
  expect(edited.parts.every(p=>d.clips.some(c=>c.id===p.providerId&&c.speed?.kind==='main'))).toBe(true);
  for(const track of ['v','a','t'])for(let f=0;f<120;f++)expect(sample(d,track,f)).toEqual(sample(before,track,f));
  for(const track of ['v','t'])for(let f=120;f<210;f++)expect(sample(d,track,f)).toEqual(sample(before,track,f<150?f:f+30));
  const fast=saved(applySequenceCommand(saved(d),{type:'set-native-global-speed',rate:r(2)}));
  expect(captionLedgers(fast).find(l=>l.captionId==='t2')!.parts).toEqual(edited.parts);
  const reset=saved(applySequenceCommand(fast,{type:'set-native-global-speed',rate:r(1)}));
  expect([before.sequenceEndFrame,d.sequenceEndFrame,fast.sequenceEndFrame,reset.sequenceEndFrame]).toEqual([240,210,120,210]);
  expect(sequenceContentBytes(reset)).toBe(sequenceContentBytes(d));expect(serializeSequence(before)).toBe(input);protectedSame(before,fast,['bgm']);
 });
 it('keeps registered independent music fixed through scoped cut and global speed',()=>{
  const raw=F0();raw.clips.find(c=>c.id==='music')!.linkGroupId='av';
  let before=applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'},{audioClipId:'music',providerId:'v1'}]});
  before=applySequenceCommand(before,{type:'upgrade-native-speed-operations'});
  before=applySequenceCommand(before,{type:'move',clipIds:['v1','a1'],deltaFrames:1,linked:false});
  expect(before.clips.find(c=>c.id==='music')!.speed!.kind).toBe('independent-audio');
  const d=cut(before,30,60,['bgm']);protectedSame(before,d,['bgm']);
  const fast=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)}));protectedSame(before,fast,['bgm']);
  for(let f=0;f<120;f++)expect(sample(fast,'bgm',f)).toEqual(sample(before,'bgm',f));
 });
 it('uses fixed completion contributions before speed media/follower projection',()=>{
  const d=cut(F4(r(1)),30,60,['bgm']);
  const projected=projectNativeSpeedMedia(d,r(16));
  expect(projected.projection.mainEndFrame).toBe(6);expect(projected.projection.sequenceEndFrame).toBe(120);
  const next=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(16)}));
  expect(next.sequenceEndFrame).toBe(120);protectedSame(d,next,['bgm']);
 });
 it('retains registered media ripple-trim restriction',()=>{
  rejected(F4(r(1)),{type:'trim',clipId:'v1',edge:'end',frame:100,ripple:true},/速度|登録/);
 });
 it('retains latent caption part identity and reserved order across delete/global16/global1',()=>{
  const before=applySequenceCommand(F4(r(1)),{type:'split',clipIds:['v1'],frame:21,linked:true}),d=cut(before,30,60,['bgm']);
  const parts=captionLedgers(d).flatMap(l=>l.parts),small=parts.find(p=>p.intentStart.num*30/p.intentStart.den===20&&p.intentEnd.num*30/p.intentEnd.den===21)!;
  expect(small).toBeDefined();const fast=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(16)}));
  expect(fast.clips.some(c=>c.id===small.reservedRenderId)).toBe(false);expect(operationBasis(fast)!.order).toContain(small.reservedRenderId);
  expect(captionLedgers(fast).flatMap(l=>l.parts)).toEqual(parts);protectedSame(before,fast,['bgm']);
  const reset=saved(applySequenceCommand(fast,{type:'set-native-global-speed',rate:r(1)}));expect(sequenceContentBytes(reset)).toBe(sequenceContentBytes(d));
 });
});

function withTiming(start:number){
 const raw=F0();raw.tracks.push({id:'fx',kind:'visual',name:'色面',enabled:true});
 raw.clips.push({id:'fade',trackId:'fx',name:'色面',startFrame:start,durationFrames:10,clock:{offset:r(-2),rate:r(2),duration:r(40)},content:{kind:'scene-fade',phase:'join',color:'#000000'}});
 return applySequenceCommand(applySequenceCommand(raw,{type:'register-native-speed',groupId:'g',mainClipIds:['v1'],mainAudioBindings:[{audioClipId:'a1',providerId:'v1'}]}),{type:'upgrade-native-speed-operations'});
}
describe('protected timing intent',()=>{
 it('retains an untouched timing record, baseline and clocks before the cut',()=>{
  const before=withTiming(10),d=cut(before,30,60,['bgm','fx']);protectedSame(before,d,['bgm','fx']);
  expect(operationBasis(d)!.timing).toEqual(operationBasis(before)!.timing);
  const fast=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(2)}));
  const reset=saved(applySequenceCommand(fast,{type:'set-native-global-speed',rate:r(1)}));expect(sequenceContentBytes(reset)).toBe(sequenceContentBytes(d));
 });
 it('rejects a protected timing record whose saved owner would need rebinding',()=>{
  rejected(withTiming(90),{type:'ripple-delete',startFrame:30,endFrame:60,preserveTrackIds:['bgm','fx']},/時間編集しない段/);
 });
});

describe('signed completion is independent of material-point maps',()=>{
 it.each([90,94] as const)('initialEnd%s survives own-protected delete/save/rates and final own removal',initial=>{
  const before=F7(initial),d=cut(before,0,1,['v','a']),floor=initial===90?-4:0;
  expect(d.rippleCompletion!.reference.endFrame).toBe(floor);expect(d.rippleCompletion!.tracks).toEqual([]);
  expect(speedProjectionForDocument(d).mainEndFrame).toBe(5);expect(d.sequenceEndFrame).toBe(10);protectedSame(before,d,['v','a']);
  const main=on(d,'main-track')[0]!;expect(main.speed!.source.sourceStart).toEqual(r(16));expect(main.speed!.source.sourceEnd).toEqual(r(100));
  for(let f=0;f<5;f++)expect(sample(d,'main-track',f)).toEqual(sample(before,'main-track',f+1));
  const slow=saved(applySequenceCommand(d,{type:'set-native-global-speed',rate:r(1)}));
  expect(speedProjectionForDocument(slow).mainEndFrame).toBe(84);expect(slow.rippleCompletion!.reference.endFrame).toBe(floor+79);expect(slow.sequenceEndFrame).toBe(floor+79);protectedSame(before,slow,['v','a']);
  const fast=saved(applySequenceCommand(slow,{type:'set-native-global-speed',rate:r(16)}));
  expect(fast.rippleCompletion!.reference.endFrame).toBe(floor);expect(fast.sequenceEndFrame).toBe(10);expect(sequenceContentBytes(fast)).toBe(sequenceContentBytes(d));
  if(initial===90)rejected(fast,{type:'delete',clipIds:['iv'],linked:true},/完成尺が負/);
  else{const removed=saved(applySequenceCommand(fast,{type:'delete',clipIds:['iv'],linked:true}));expect(removed.sequenceEndFrame).toBe(0);expect(clipEnd(on(removed,'main-track')[0]!)).toBe(5);}
 });
});
