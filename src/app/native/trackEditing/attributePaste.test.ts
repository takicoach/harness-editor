import { expect, it } from 'vitest';
import { DEFAULT_MAIN_LAYOUT } from '../../../core/mainLayout';
import { defaultColorGrade } from '../../../core/colorGrade';
import { DEFAULT_SELECTIVE_HSL } from '../../../core/colorHsl';
import type { ClipVisual } from '../../../core/sequence/model';
import { applySequenceCommand } from '../../../core/sequence/commands';
import { applyNativeAgentEdit } from '../../../core/sequence/nativeAgentCommands';
import { stillColorGrade } from '../../../core/sequence/renderExtras';
import { rational as r } from '../../../core/sequence/time';
import { labDocument, throughServer, withV2 } from './__fixtures__/lab';
import { availableAttributeRemoval,availableAttributes,planAttributePaste,planAttributeRemoval } from './attributePaste';

it('pastes the copied visible opacity into a point at the destination playhead',()=>{
  const doc=labDocument(),source=doc.clips.find(clip=>clip.id==='a-v')!,target=doc.clips.find(clip=>clip.id==='b-v')!;
  source.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],
    propertyKeyframes:{opacity:[{frame:r(0),value:{opacity:.2}},{frame:r(40),value:{opacity:.6}}]}};
  target.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[],propertyKeyframes:{opacity:[{frame:r(0),value:{opacity:1}}]}};
  const time=target.startFrame+12;
  const result=throughServer(doc,planAttributePaste(doc,[source],[target.id],['opacity'],new Set(),time,source.startFrame+20));
  const points=result.after.clips.find(clip=>clip.id===target.id)!.visual!.propertyKeyframes!.opacity!;
  expect(points).toHaveLength(2);
  expect(points[1]!.frame).toEqual(r(12));
  expect(points[1]!.value.opacity).toBeCloseTo(.4);
  expect(result.restoredByOneUndo).toBe(true);
  expect(()=>planAttributePaste(doc,[source],[target.id],['opacity'],new Set(),target.startFrame-1,source.startFrame+20)).toThrow(/再生位置/);
});

it('applies only the chosen fields to the matching linked destinations with one Undo',()=>{
  const doc=labDocument(),source=structuredClone(doc.clips.slice(0,2)),target=doc.clips.find(clip=>clip.id==='b-v')!;
  source[0]!.visual={layout:{...DEFAULT_MAIN_LAYOUT,position:{x:.3,y:-.4},scale:1.5,rotation:20},opacity:.4,keyframes:[],
    crop:{top:10,right:20,bottom:0,left:0}};
  if(source[1]!.content.kind!=='audio'||source[0]!.content.kind!=='video')throw new Error('映像と音声の試験素材');
  source[1]!.content.settings.gainDb=-8;
  source[0]!.content.rate=r(2);
  const command=planAttributePaste(doc,source,['b-v','b-a'],['position','crop','gain','speed'],new Set());
  const result=throughServer(doc,command),after=result.after.clips.find(clip=>clip.id===target.id)!;
  expect(after.visual).toMatchObject({layout:{position:{x:.3,y:-.4},scale:1,rotation:0},opacity:1,crop:source[0]!.visual.crop});
  expect(after.durationFrames).toBe(600);
  expect(result.after.clips.find(clip=>clip.id==='b-a')?.content).toMatchObject({rate:r(2),settings:{gainDb:-8}});
  expect(result.restoredByOneUndo).toBe(true);
  expect(()=>planAttributePaste(doc,source,['b-v'],['speed'],new Set(['a1']))).toThrow();
});

it('keeps gain on explicitly selected destinations but applies speed to their linked pair',()=>{
  const doc=labDocument(),source=structuredClone(doc.clips.slice(0,2));
  if(source[0]!.content.kind!=='video'||source[1]!.content.kind!=='audio')throw new Error('映像と音声の試験素材');
  source[0]!.content.rate=r(2);
  source[1]!.content.settings.gainDb=-8;
  const run=throughServer(doc,planAttributePaste(doc,source,['b-v'],['speed','gain'],new Set()));
  expect(run.after.clips.find(clip=>clip.id==='b-a')?.content).toMatchObject({rate:r(2),settings:{gainDb:0}});
  expect(run.after.clips.find(clip=>clip.id==='b-v')?.content).toMatchObject({rate:r(2)});
  expect(run.restoredByOneUndo).toBe(true);
});

it('pastes position independently and accepts an explicit RGB curve on the image',()=>{
  const doc=withV2(labDocument()),source=doc.clips.find(clip=>clip.id==='a-v')!,image=doc.clips.find(clip=>clip.id==='overlay')!;
  doc.assets.push({kind:'image',id:'still',file:'public/still.png',name:'画像',fingerprint:'still',streams:[]});
  image.content={kind:'image',assetId:'still'};
  const visual={layout:{...DEFAULT_MAIN_LAYOUT,position:{x:.3,y:0}},opacity:1,keyframes:[],
    colorGrade:{...defaultColorGrade(),curves:{red:[{x:0,y:0},{x:100,y:70}]}}};
  source.visual=visual;
  const after=throughServer(doc,planAttributePaste(doc,[source],[image.id],['position'],new Set())).after;
  const rendered=after.clips.find(clip=>clip.id===image.id)!;
  expect(rendered.visual).toMatchObject({layout:{position:{x:.3,y:0}}});
  expect(rendered.visual?.colorGrade).toBeUndefined();
  const graded=applySequenceCommand(after,{type:'update-clip',clipId:image.id,patch:{visual}});
  expect(graded.clips.find(c=>c.id===image.id)?.visual?.colorGrade?.curves).toEqual(visual.colorGrade.curves);
});

it('pastes selected color attributes between images and video in one edit without putting HSL on an image',()=>{
  const doc=withV2(labDocument()),image=doc.clips.find(c=>c.id==='overlay')!,video=doc.clips.find(c=>c.id==='b-v')!;
  doc.assets.push({kind:'image',id:'still',file:'public/still.png',name:'画像',fingerprint:'still',streams:[]},
    {kind:'lut',id:'cube',file:'public/palette.cube',name:'palette.cube',fingerprint:'cube',streams:[]});
  image.content={kind:'image',assetId:'still',style:'plain'};
  const colorGrade={...defaultColorGrade(),curves:{red:[{x:0,y:0},{x:100,y:70}]}};
  const lut={assetId:'cube',intensity:.4};
  const visual:ClipVisual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade,lut};
  const copied={...image,visual};
  expect(availableAttributes([copied],[image,video])).toEqual(expect.arrayContaining(['colorGrade','lut']));
  const result=throughServer(doc,planAttributePaste(doc,[copied],[image.id,video.id],['colorGrade','lut'],new Set()));
  for(const id of [image.id,video.id])expect(result.after.clips.find(c=>c.id===id)?.visual).toMatchObject({colorGrade,lut});
  expect(result.restoredByOneUndo).toBe(true);

  const fromVideo={...video,visual:{...visual,colorGrade:{...colorGrade,selectiveHsl:{...DEFAULT_SELECTIVE_HSL,saturation:25}}}};
  const back=throughServer(doc,planAttributePaste(doc,[fromVideo],[image.id],['colorGrade'],new Set()));
  expect(back.after.clips.find(c=>c.id===image.id)?.visual?.colorGrade).toEqual(colorGrade);
  expect(back.after.clips.find(c=>c.id===image.id)?.visual?.lut).toBeUndefined();
});

it('lets a CLI brightness edit change the effective grade after pasting onto an image with a look',()=>{
  const doc=withV2(labDocument()),image=doc.clips.find(c=>c.id==='overlay')!,video=doc.clips.find(c=>c.id==='b-v')!;
  doc.assets.push({kind:'image',id:'still',file:'public/still.png',name:'画像',fingerprint:'still',streams:[]});
  image.content={kind:'image',assetId:'still',style:'plain'};
  image.visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],look:{grade:{...defaultColorGrade(),brightness:-20},blur:2}};
  const curves={red:[{x:0,y:0},{x:100,y:70}]};
  video.visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade:{...defaultColorGrade(),brightness:15,contrast:7,curves}};
  const pasted=throughServer(doc,planAttributePaste(doc,[video],[image.id],['colorGrade'],new Set())).after;
  const edited=applyNativeAgentEdit(pasted,{documentId:pasted.id,commands:[
    {type:'update-clip-visual',clipId:image.id,patch:{colorGrade:{brightness:35}}},
  ]});
  const visual=edited.clips.find(c=>c.id===image.id)?.visual;
  expect(stillColorGrade(visual)).toMatchObject({brightness:35,contrast:7,curves});
  expect(pasted.clips.find(c=>c.id===image.id)?.visual?.look).toEqual({blur:2});
  expect(visual?.look).toEqual({blur:2});
});

it('uses only the existing still look for a basic-only paste',()=>{
  const doc=withV2(labDocument()),image=doc.clips.find(c=>c.id==='overlay')!,video=doc.clips.find(c=>c.id==='b-v')!;
  doc.assets.push({kind:'image',id:'still',file:'public/still.png',name:'画像',fingerprint:'still',streams:[]});
  image.content={kind:'image',assetId:'still',style:'plain'};
  video.visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade:{...defaultColorGrade(),brightness:15}};
  const pasted=throughServer(doc,planAttributePaste(doc,[video],[image.id],['colorGrade'],new Set())).after;
  const visual=pasted.clips.find(c=>c.id===image.id)?.visual;
  expect(visual?.colorGrade).toBeUndefined();
  expect(visual?.look?.grade).toEqual(video.visual.colorGrade);
});

it('offers and pastes authored neutral points without replacing the destination LUT',()=>{
  const doc=withV2(labDocument()),image=doc.clips.find(c=>c.id==='overlay')!;
  doc.assets.push({kind:'image',id:'still',file:'public/still.png',name:'画像',fingerprint:'still',streams:[]},
    {kind:'lut',id:'cube',file:'public/palette.cube',name:'palette.cube',fingerprint:'cube',streams:[]});
  image.content={kind:'image',assetId:'still',style:'plain'};
  const lut={assetId:'cube',intensity:.4},curves={red:[{x:0,y:0},{x:50,y:50},{x:100,y:100}]};
  image.visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade:{...defaultColorGrade(),curves:{red:[{x:0,y:0},{x:100,y:70}]}},lut};
  const copied={...image,visual:{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],colorGrade:{...defaultColorGrade(),curves}}};
  expect(availableAttributes([copied],[image])).toContain('colorGrade');
  const result=throughServer(doc,planAttributePaste(doc,[copied],[image.id],['colorGrade'],new Set()));
  expect(result.after.clips.find(c=>c.id===image.id)?.visual).toMatchObject({colorGrade:{curves},lut});
  expect(result.restoredByOneUndo).toBe(true);
});

it('pastes attributes onto one hundred clips in one server operation and restores all with one Undo',()=>{
  const doc=labDocument(),{linkGroupId:_link,...seed}=doc.clips[0]!;
  const source={...seed,visual:{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:.5,keyframes:[]}};
  doc.clips=Array.from({length:100},(_,index)=>({
    ...seed,id:`paste-${index}`,startFrame:index*5,durationFrames:5,
    clock:{offset:r(0),rate:r(1),duration:r(5)},
  }));
  doc.sequenceEndFrame=500;
  const selected=doc.clips.map(clip=>clip.id);
  const result=throughServer(doc,planAttributePaste(doc,[source],selected,['opacity'],new Set()));
  expect(result.after.clips.map(clip=>clip.visual?.opacity)).toEqual(selected.map(()=>.5));
  expect(result.restoredByOneUndo).toBe(true);
});


it('removes only the selected attributes and their clocks, with one undo and the same locks as paste',()=>{
  const doc=labDocument(), video=doc.clips.find(clip=>clip.id==='b-v')!, audio=doc.clips.find(clip=>clip.id==='b-a')!;
  video.visual={layout:{...DEFAULT_MAIN_LAYOUT,position:{x:.4,y:.2},scale:1.5},opacity:.75,
    keyframes:[{frame:r(10),value:{position:{x:.2,y:0},rotation:30}}],
    propertyKeyframes:{position:[{frame:r(10),value:{position:{x:.2,y:0}}}],opacity:[{frame:r(30),value:{opacity:.5}}]},
    propertyKeyframesOutside:{position:'base',opacity:'hold'},crop:{left:10,right:0,top:0,bottom:0}};
  if(audio.content.kind!=='audio')throw new Error('音声が必要です');
  audio.content.settings={...audio.content.settings,gainDb:-6,fadeInFrames:10};
  audio.content.volumeCurve=[{at:4,level:.5}];
  const ids=[video.id,audio.id];
  expect(()=>planAttributeRemoval(doc,ids,['position','gain'],new Set([audio.trackId]))).toThrow(/ロック/);
  const result=throughServer(doc,planAttributeRemoval(doc,ids,['position','gain'],new Set())!);
  const v=result.after.clips.find(clip=>clip.id===video.id)!.visual!, a=result.after.clips.find(clip=>clip.id===audio.id)!.content;
  expect(v.layout).toMatchObject({position:{x:0,y:0},scale:1.5});
  expect(v.keyframes).toEqual([{frame:r(10),value:{rotation:30}}]);
  expect(v.propertyKeyframes).toEqual({opacity:video.visual.propertyKeyframes?.opacity});
  expect(v.propertyKeyframesOutside).toEqual({opacity:'hold'});
  expect(v.crop).toEqual(video.visual.crop);
  expect(a).toMatchObject({settings:{gainDb:0,fadeInFrames:10}});
  expect(a).not.toHaveProperty('volumeCurve');
  expect(result.restoredByOneUndo).toBe(true);
});


it('offers and sends no reset when the selection is already at the defaults',()=>{
  const doc=labDocument();
  const ids=['a-v','a-a'];
  const video=doc.clips.find(clip=>clip.id===ids[0])!;
  video.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[]};
  const clips=doc.clips.filter(clip=>ids.includes(clip.id));
  expect(availableAttributeRemoval(clips)).toEqual([]);
  expect(planAttributeRemoval(doc,ids,['position','scale','rotation','opacity','crop','gain'],new Set())).toBeNull();
  video.visual.opacity=.5;
  expect(availableAttributeRemoval(clips)).toEqual(['opacity']);
  expect(planAttributeRemoval(doc,ids,['scale','gain'],new Set())).toBeNull();
});
