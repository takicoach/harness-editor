import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import {parseSequence,serializeSequence} from './validate';

it('switches aligned camera views in one edit, splitting at the playhead and leaving only the chosen audio',()=>{
  const doc=fixture();
  const v=structuredClone(doc.clips.find(clip=>clip.id==='video')!);
  const a=structuredClone(doc.clips.find(clip=>clip.id==='audio')!);
  v.linkGroupId='angle-1';a.linkGroupId='angle-1';
  const tracks=[...doc.tracks,{id:'v-camera',name:'映像2',kind:'visual' as const,enabled:true},
    {id:'a-camera',name:'原音2',kind:'audio' as const,enabled:true}];
  const source={...doc,tracks,clips:[v,a,{...v,id:'camera-2',trackId:'v-camera',linkGroupId:'angle-2'},
    {...a,id:'camera-audio-2',trackId:'a-camera',linkGroupId:'angle-2'}]};
  const grouped=applySequenceCommand(source,{type:'create-camera-group',groupId:'angle-group',videoIds:[v.id,'camera-2'],audioId:a.id});
  const result=applySequenceCommand(grouped,{type:'switch-camera-angle',groupId:'angle-group',angle:2,frame:20});
  expect(result.revision).toBe(grouped.revision+1);
  const vis=result.clips.filter(clip=>clip.content.kind==='video');
  expect(vis.map(clip=>[clip.startFrame,clip.cameraAngle?.number,clip.enabled!==false])).toEqual([
    [0,1,true],[20,1,false],[0,2,false],[20,2,true],
  ]);
  expect(result.clips.filter(clip=>clip.content.kind==='audio'&&clip.enabled!==false).map(clip=>clip.id)).toEqual([a.id]);
  expect(parseSequence(serializeSequence(result))).toEqual(result);
  expect(source.clips.every(clip=>clip.enabled!==false)).toBe(true);
});
