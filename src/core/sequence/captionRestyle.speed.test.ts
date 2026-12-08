import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {planCaptionRestyle} from './captionRestyle';
import {DEFAULT_TEXT_APPEARANCE,type SequenceDocument} from './model';
import {rational as r} from './time';
import {parseSequence,serializeSequence,validateSequenceDocument} from './validate';

// 速度を登録した案件（lateSpeedRegistration.test.ts と同じ文書）。登録字幕は記録（ledger）から作り直されるので、記録にも同じ値が入る必要がある。
function fixture():SequenceDocument{return {schemaVersion:2,id:'cut-test',name:'cut',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:120,background:'#000',assets:[{id:'media',kind:'media',file:'media/a.mp4',name:'a',fingerprint:'a',streams:[{kind:'video',index:0,codec:'h264',duration:r(10),width:320,height:180,frameRate:r(30)},{kind:'audio',index:1,codec:'aac',duration:r(10),sampleRate:48000,channels:2}]}],tracks:[{id:'v',kind:'visual',name:'v',enabled:true},{id:'a',kind:'audio',name:'a',enabled:true},{id:'t',kind:'visual',name:'t',enabled:true}],transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},clips:[
{id:'v1',trackId:'v',name:'映像',startFrame:0,durationFrames:120,linkGroupId:'av',clock:{offset:r(7),rate:r(2),duration:r(250)},content:{kind:'video',assetId:'media',streamIndex:0,sourceIn:r(0),rate:r(2)}},
{id:'a1',trackId:'a',name:'原音',startFrame:0,durationFrames:120,linkGroupId:'av',clock:{offset:r(3),rate:r(3),duration:r(400)},content:{kind:'audio',assetId:'media',streamIndex:1,sourceIn:r(0),rate:r(2),role:'speech',loop:false,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}},
{id:'t1',trackId:'t',name:'字幕',startFrame:0,durationFrames:120,clock:{offset:r(0),rate:r(1),duration:r(120)},content:{kind:'telop',data:{text:'元の本文'}},anchor:{kind:'source',role:'speech',sourceAssetId:'media',clipOccurrenceId:'a1',sourceStart:r(0),sourceEnd:r(8)}}]};}

function registeredAfterCut(){
 let d=applySequenceCommand(fixture(),{type:'ripple-delete',startFrame:30,endFrame:60});
 return applySequenceCommand(d,{type:'register-native-speed',groupId:'speed',mainClipIds:d.clips.filter(c=>c.content.kind==='video').map(c=>c.id),mainAudioBindings:d.clips.filter(c=>c.content.kind==='audio').map(c=>({audioClipId:c.id,providerId:d.clips.find(v=>v.content.kind==='video'&&v.startFrame===c.startFrame)!.id}))});
}

it('restyles registered captions of a speed document through the ledger in one command',()=>{
 let d=registeredAfterCut();
 for(const c of d.clips.filter(x=>x.content.kind==='telop'))
  d=applySequenceCommand(d,{type:'update-clip',clipId:c.id,patch:{content:{...c.content,textMode:'free',appearance:{...DEFAULT_TEXT_APPEARANCE}} as typeof c.content}});
 const ids=planCaptionRestyle(d,{color:'#ffdc00'}).targets.map(t=>t.clipId);
 expect(ids.length).toBeGreaterThan(1);
 const next=applySequenceCommand(d,{type:'restyle-captions',clipIds:ids,style:{color:'#ffdc00'}});
 for(const id of ids){const c=next.clips.find(x=>x.id===id)!;expect(c.content.kind==='telop'&&c.content.appearance?.color).toBe('#ffdc00');}
 validateSequenceDocument(next);
 const reloaded=parseSequence(serializeSequence(next));
 for(const id of ids){const c=reloaded.clips.find(x=>x.id===id)!;expect(c.content.kind==='telop'&&c.content.appearance?.color).toBe('#ffdc00');}
});
