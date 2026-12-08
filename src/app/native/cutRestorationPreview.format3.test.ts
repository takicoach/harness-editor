import {expect,it,vi} from 'vitest';
import {applySequenceCommand,previewCutRestoration,previewCutRestorationLength,type SequenceCommand} from '../../core/sequence/commands';
import {fixture} from '../../core/sequence/fixtures';
import type {SequenceDocument} from '../../core/sequence/model';
import {ownershipCut} from '../../core/sequence/rippleOwnershipV2.fixture';
import {F0,F2,F4,F5,F6,scopedCut} from '../../core/sequence/rippleScope.fixture';
import {rational} from '../../core/sequence/time';
import {cutBandKind,withThreeBandKinds} from './__fixtures__/cutBandKinds';
import {createCutRestorationPreview,readsRestoreLocation} from './cutRestorationPreview';

/** 本番の復元を試す下見と、長さだけの下見の呼び出しを数える（中身は本物）。 */
const calls=vi.hoisted(()=>({trial:0,length:0}));
vi.mock('../../core/sequence/commands',async importOriginal=>{
  const actual=await importOriginal<typeof import('../../core/sequence/commands')>();
  return {...actual,
    previewCutRestoration:(...args:Parameters<typeof actual.previewCutRestoration>)=>{calls.trial++;return actual.previewCutRestoration(...args);},
    previewCutRestorationLength:(...args:Parameters<typeof actual.previewCutRestorationLength>)=>{calls.length++;return actual.previewCutRestorationLength(...args);}};
});
const answer=(compute:()=>{durationFrames:number})=>{
  try{return {duration:compute().durationFrames,error:null};}
  catch(cause){return {duration:null,error:cause instanceof Error?cause.message:String(cause)};}
};
/** ロックの前に詰めた（段の範囲を持たない）帯 30 件と、ロックで詰めた帯 1 件を持つ版 3 の文書。 */
function format3WithOldBands():SequenceDocument{
  let document=fixture();
  // 後ろから詰めるので、前の位置はずれない。
  for(let index=29;index>=0;index--)document=applySequenceCommand(document,{type:'ripple-delete',startFrame:index*9+5,endFrame:index*9+7});
  return applySequenceCommand(document,{type:'ripple-delete',startFrame:1,endFrame:4,preserveTrackIds:['a2']} as SequenceCommand);
}

it('版 3 の文書でも、段の範囲を持たない帯 30 件は長さだけの下見になり、関係の無い編集の後は 1 件も作り直さない',()=>{
  const document=format3WithOldBands();
  expect(document.schemaVersion).toBe(3);
  const oldBands=document.cutArchive!.entries.filter(entry=>entry.rippleScope===undefined);
  expect(oldBands).toHaveLength(30);
  const preview=createCutRestorationPreview();
  calls.trial=0;calls.length=0;
  for(const entry of oldBands)expect(preview(document,entry.id)).toEqual(answer(()=>previewCutRestorationLength(document,entry.id)));
  expect({trial:calls.trial,length:calls.length}).toEqual({trial:0,length:60});
  const caption=document.clips.find(clip=>clip.trackId==='v2')!;
  const edited=applySequenceCommand(document,{type:'update-clip',clipId:caption.id,patch:{name:'関係の無い編集'}} as SequenceCommand);
  // 版 3 の文書は編集のたびに完成尺の記録が新しいオブジェクトになる。長さだけの下見はそれを読まない。
  expect(edited.rippleCompletion).not.toBe(document.rippleCompletion);
  calls.trial=0;calls.length=0;
  for(const entry of oldBands)expect(preview(edited,entry.id)).toEqual(answer(()=>previewCutRestorationLength(edited,entry.id)));
  expect({trial:calls.trial,length:calls.length}).toEqual({trial:0,length:30});
});
it('段の範囲を持たない帯の長さだけの下見は、本番の試行が通る位置での本番の長さと同じ',()=>{
  const document=format3WithOldBands();
  let compared=0;
  for(const entry of document.cutArchive!.entries.filter(item=>item.rippleScope===undefined)){
    const trial=answer(()=>previewCutRestoration(document,entry.id,undefined,0));
    if(trial.error!==null)continue;
    expect(answer(()=>previewCutRestorationLength(document,entry.id))).toEqual(trial);
    compared++;
  }
  expect(compared).toBeGreaterThan(0);
});

const apply=(document:SequenceDocument,command:unknown)=>applySequenceCommand(document,command as SequenceCommand);
/** 旧来 10・段を絞った帯 10・all-live 10 の版 3 の文書（字幕一覧の試験と同じ並び）。 */
const threeKinds=()=>withThreeBandKinds(fixture(),{first:5,spacing:9,width:2,preserveTrackIds:['a2']});

it('版 3 の文書で、全部の段を詰めた普通のカットの帯（all-live）は長さだけの下見になり、関係の無い編集の後は作り直さない',()=>{
  const document=threeKinds();
  expect(document.schemaVersion).toBe(3);
  const entries=document.cutArchive!.entries;
  const allLive=entries.filter(entry=>cutBandKind(entry)==='all-live');
  expect(entries.map(cutBandKind).sort()).toEqual([...Array(10).fill('all-live'),...Array(10).fill('legacy'),...Array(10).fill('scoped')]);
  // 本番の試行を読むのは段を絞った帯だけ。
  expect(entries.filter(readsRestoreLocation).map(cutBandKind)).toEqual(Array(10).fill('scoped'));
  const preview=createCutRestorationPreview();
  calls.trial=0;calls.length=0;
  for(const entry of allLive)expect(preview(document,entry.id)).toEqual(answer(()=>previewCutRestorationLength(document,entry.id)));
  expect({trial:calls.trial,length:calls.length}).toEqual({trial:0,length:20});
  const caption=document.clips.find(clip=>clip.trackId==='v2')!;
  const edited=apply(document,{type:'update-clip',clipId:caption.id,patch:{name:'関係の無い編集'}});
  calls.trial=0;calls.length=0;
  for(const entry of allLive)preview(edited,entry.id);
  expect({trial:calls.trial,length:calls.length}).toEqual({trial:0,length:0});
});

/**
 * all-live の帯を持つ版 3 の文書。速度の変更（遅く・速く）、独自の速度の段、転換、固定の段、
 * 続けて詰めた帯の並び（グループ）、詰めた後に足した段を含む。
 * どれも本物の命令だけで作る。
 */
const allLiveDocuments:Record<string,{make:()=>SequenceDocument;places?:number[];few?:true}>={
  // 帯が多く 1 回の試行が重いので、全体を元の位置と真ん中へ戻す所だけを比べる。
  '字幕一覧と同じ 30 件':{make:threeKinds,few:true},
  '段が 4 つ':{make:()=>apply(apply(scopedCut(F0(),90,100,['bgm']),{type:'ripple-delete',startFrame:40,endFrame:50}),{type:'ripple-delete',startFrame:10,endFrame:25})},
  '空の段と終わりの外の音楽':{make:()=>apply(apply(scopedCut(F2(),90,100,['bgm']),{type:'ripple-delete',startFrame:40,endFrame:50}),{type:'ripple-delete',startFrame:60,endFrame:65})},
  '詰めた後に 1/2 倍速':{make:()=>apply(apply(apply(scopedCut(F4(),40,50,['bgm']),{type:'ripple-delete',startFrame:10,endFrame:20}),{type:'ripple-delete',startFrame:25,endFrame:33}),{type:'set-native-global-speed',rate:rational(1,2)})},
  '1/2 倍速で詰めた後に 3 倍速':{make:()=>apply(apply(scopedCut(F4(rational(1,2)),40,50,['bgm']),{type:'ripple-delete',startFrame:10,endFrame:20}),{type:'set-native-global-speed',rate:rational(3)})},
  '独自の速度の段':{make:()=>apply(apply(scopedCut(F5(),90,100,['bgm']),{type:'ripple-delete',startFrame:40,endFrame:50}),{type:'ripple-delete',startFrame:110,endFrame:125})},
  // 52 は詰めた後の転換の途中（本番の試行も本番の復元も断る位置）。
  '転換':{make:()=>apply(apply(scopedCut(F6(),90,100,['bgm']),{type:'ripple-delete',startFrame:20,endFrame:30}),{type:'ripple-delete',startFrame:70,endFrame:75}),places:[52]},
  '転換のある固定の段':{make:()=>apply(scopedCut(F6(true),90,100,['bgm']),{type:'ripple-delete',startFrame:20,endFrame:30})},
  '続けて詰めた帯と 2 倍速':{make:()=>apply(apply(apply(apply(ownershipCut(),{type:'ripple-delete',startFrame:40,endFrame:50}),{type:'ripple-delete',startFrame:35,endFrame:45}),{type:'ripple-delete',startFrame:5,endFrame:15}),{type:'set-native-global-speed',rate:rational(2)})},
  '詰めた後に足した段':{make:()=>{
    const cut=apply(apply(ownershipCut(),{type:'ripple-delete',startFrame:40,endFrame:50}),{type:'add-track',track:{id:'later',kind:'audio',name:'後で足した段',enabled:true}});
    const clip=structuredClone(cut.clips.find(item=>item.id==='music')!);clip.id='later-audio';clip.trackId='later';clip.startFrame=35;clip.durationFrames=20;
    return apply(cut,{type:'insert',clips:[clip]});
  }},
};
it.each(Object.entries(allLiveDocuments))('all-live の帯の軽い下見の長さは、どの戻す位置・範囲でも本番の試行の長さと同じ。本番の試行が断る所では本番の復元も同じ理由で断る（%s）',(_,{make,places=[],few})=>{
  const document=make();
  expect(document.schemaVersion).toBe(3);
  const allLive=document.cutArchive!.entries.filter(entry=>cutBandKind(entry)==='all-live');
  expect(allLive.length).toBeGreaterThan(0);
  let refused=0;
  for(const entry of allLive){
    const ranges=[undefined,...(!few&&entry.durationFrames>2?[{startFrame:1,endFrame:entry.durationFrames-1}]:[])];
    // 元の位置（undefined）・先頭・真ん中・末尾と、文書ごとの位置。
    const middle=Math.floor(document.sequenceEndFrame/2);
    const locations=few?[undefined,middle]:[undefined,0,middle,document.sequenceEndFrame,...places];
    for(const range of ranges)for(const atFrame of locations){
      const light=answer(()=>previewCutRestorationLength(document,entry.id,range));
      const trial=answer(()=>previewCutRestoration(document,entry.id,range,atFrame));
      const restored=answer(()=>({durationFrames:apply(document,{type:'restore-cut',entryId:entry.id,...(range?{range}:{}),...(atFrame===undefined?{}:{atFrame})}).sequenceEndFrame}));
      const input=JSON.stringify({entry:entry.id,range,atFrame});
      expect(light.error,input).toBeNull();
      if(trial.error===null){
        expect(light.duration,input).toBe(trial.duration);
        expect(restored.error,input).toBeNull();
      }else{expect(restored.error,input).toBe(trial.error);refused++;}
    }
  }
  // 断る位置を足した文書では、断る場面を実際に通った事を確かめる。
  if(places.length)expect(refused).toBeGreaterThan(0);
},30000);
