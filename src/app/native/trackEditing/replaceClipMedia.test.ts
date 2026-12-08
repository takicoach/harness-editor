import { expect, it } from 'vitest';
import { DEFAULT_MAIN_LAYOUT } from '../../../core/mainLayout';
import { applySequenceCommand } from '../../../core/sequence/commands';
import { rational as r } from '../../../core/sequence/time';
import { labDocument, throughServer } from './__fixtures__/lab';
import { planReplaceClipMedia } from './replaceClipMedia';

it('replaces the media of both selected streams and keeps their edit and effects',()=>{
  const doc=labDocument(),video=doc.clips[0]!,audio=doc.clips[1]!;
  doc.materialFolders=[{id:'first',name:'撮影日1'},{id:'second',name:'撮影日2'}];
  doc.assets[0]!.materialFolderId='first';doc.assets[1]!.materialFolderId='second';
  video.visual={layout:{...DEFAULT_MAIN_LAYOUT,scale:1.5},opacity:.8,keyframes:[],crop:{left:10,right:0,top:0,bottom:0}};
  if(audio.content.kind!=='audio')throw new Error('Audio fixture required');
  audio.content.settings.gainDb=-12;
  const result=throughServer(doc,planReplaceClipMedia(doc,['a-v','a-a'],'clipB',new Set()));
  expect(result.after.clips.find(clip=>clip.id===video.id)).toEqual({...video,content:{...video.content,assetId:'clipB'}});
  expect(result.after.clips.find(clip=>clip.id===audio.id)).toEqual({...audio,content:{...audio.content,assetId:'clipB'}});
  expect(result.after.assets.map(asset=>asset.materialFolderId)).toEqual(doc.assets.map(asset=>asset.materialFolderId));
  expect(result.restoredByOneUndo).toBe(true);
});

it('rejects a short replacement, a missing stream and a locked target',()=>{
  const doc=labDocument(),asset=doc.assets[1]!;
  const plan=()=>planReplaceClipMedia(doc,['a-v','a-a'],asset.id,new Set());
  expect(()=>planReplaceClipMedia(doc,['a-v','a-a'],asset.id,new Set(['a1']))).toThrow();
  asset.streams[0]!.duration=r(2);
  expect(plan).toThrow('素材の長さ');
  asset.streams=asset.streams.filter(stream=>stream.kind==='audio');
  expect(plan).toThrow();
});

it('replaces only the selected stream when the linked partner is not selected',()=>{
  const doc=labDocument();
  const run=throughServer(doc,planReplaceClipMedia(doc,['a-v'],'clipB',new Set()));
  expect(run.after.clips.find(clip=>clip.id==='a-v')?.content).toMatchObject({assetId:'clipB'});
  expect(run.after.clips.find(clip=>clip.id==='a-a')).toEqual(doc.clips.find(clip=>clip.id==='a-a'));
});

it('keeps the original edit-note anchor and archived media after a live replacement',()=>{
  const noted=applySequenceCommand(labDocument(),{type:'add-edit-note',at:'2026-11-21T00:00:00.000Z',frame:10,text:'確認'});
  const doc=applySequenceCommand(noted,{type:'ripple-delete',startFrame:30,endFrame:60});
  const entry=doc.cutArchive!.entries[0]!;
  const live=doc.clips.find(clip=>clip.trackId==='v1'&&clip.startFrame===0)!;
  const run=throughServer(doc,planReplaceClipMedia(doc,[live.id],'clipB',new Set()));
  expect(run.after.editNotes![0]).toMatchObject({anchor:noted.editNotes![0]!.anchor,resolution:'lost'});
  const archive=run.after.cutArchive!.entries.find(item=>item.id===entry.id)!;
  expect(archive.clips).toEqual(entry.clips);
  const restored=applySequenceCommand(run.after,{type:'restore-cut',entryId:entry.id});
  expect(restored.clips.find(clip=>clip.trackId==='v1'&&clip.startFrame===30)?.content).toMatchObject({assetId:'clipA'});
  expect(restored.clips.find(clip=>clip.id===live.id)?.content).toMatchObject({assetId:'clipB'});
  expect(run.restoredByOneUndo).toBe(true);
});

it('uses the source monitor mark for both linked streams and offsets an existing held frame',()=>{
  const doc=labDocument(),video=doc.clips[0]!,audio=doc.clips[1]!;
  if(video.content.kind!=='video'||audio.content.kind!=='audio')throw new Error('映像と音声が必要です');
  video.content.sourceIn=r(2);audio.content.sourceIn=r(2);video.content.heldSourceTime=r(3);
  doc.assets.forEach(asset=>asset.streams.forEach(stream=>{stream.duration=r(90);}));
  const targets=[video.id,audio.id];
  const result=throughServer(doc,planReplaceClipMedia(doc,targets,'clipB',new Set(),r(5,2)));
  expect(result.after.clips.find(clip=>clip.id===video.id)).toMatchObject({startFrame:video.startFrame,durationFrames:video.durationFrames,
    content:{assetId:'clipB',sourceIn:r(5,2),heldSourceTime:r(7,2)}});
  expect(result.after.clips.find(clip=>clip.id===audio.id)?.content).toMatchObject({assetId:'clipB',sourceIn:r(5,2)});
  expect(result.restoredByOneUndo).toBe(true);
  expect(()=>planReplaceClipMedia(doc,targets,'clipB',new Set(),r(300))).toThrow(/素材の長さ/);
});
