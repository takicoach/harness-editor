import {expect,it} from 'vitest';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import {parseSequence,serializeSequence} from './validate';
import {activeVisualMasks,isMaskInverted,setVisualMasks} from './visualMask';

it('persists additional shapes beside the legacy mask and binds them to its geometry',()=>{
  const primary={kind:'rect' as const,x:.1,y:.1,width:.5,height:.5,feather:0};
  const ellipse={...primary,kind:'ellipse' as const,x:.4};
  const visual={layout:DEFAULT_MAIN_LAYOUT,keyframes:[],opacity:1};
  setVisualMasks(visual,[primary,ellipse]);
  const edited=applySequenceCommand(fixture(),{type:'update-clip',clipId:'video',patch:{visual}});
  const saved=parseSequence(serializeSequence(edited)).clips.find(clip=>clip.id==='video')!.visual!;
  expect(activeVisualMasks(saved)).toEqual([primary,ellipse]);
  expect(activeVisualMasks({...saved,mask:{...primary,feather:12}})).toEqual([{...primary,feather:12},ellipse]);
  expect(activeVisualMasks({...saved,mask:undefined})).toEqual([]);
  expect(activeVisualMasks({...saved,mask:{...primary,x:.2}})).toEqual([{...primary,x:.2}]);
  expect(()=>applySequenceCommand(fixture(),{type:'update-clip',clipId:'video',patch:{visual:{
    ...saved,extraMasks:{anchor:primary,shapes:[ellipse,ellipse,ellipse,ellipse]},
  }}})).toThrow(/追加の切り抜き/);
  setVisualMasks(saved,[ellipse]);
  expect(saved.mask).toEqual(ellipse);
  expect(saved.extraMasks).toBeUndefined();
});

it('preserves mask inversion beside the legacy shape and rejects an invalid polarity',()=>{
  const original=fixture();
  const mask={kind:'rect' as const,x:.1,y:.1,width:.5,height:.5,feather:5};
  const visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),keyframes:[],opacity:1,mask,maskInverted:{...mask}};
  const edited=applySequenceCommand(original,{type:'update-clip',clipId:'video',patch:{visual}});
  const reopened=parseSequence(serializeSequence(edited));
  expect(reopened.schemaVersion).toBe(original.schemaVersion);
  expect(reopened.clips.find(clip=>clip.id==='video')?.visual).toMatchObject({mask,maskInverted:mask});
  expect(()=>applySequenceCommand(original,{type:'update-clip',clipId:'video',patch:{visual:{
    ...visual,maskInverted:{...mask,width:0},
  }}})).toThrow(/切り抜きの反転/);
  expect(isMaskInverted(visual)).toBe(true);
  expect(isMaskInverted({...visual,mask:{...mask,feather:15}})).toBe(true);
  expect(isMaskInverted({...visual,mask:undefined})).toBe(false);
  expect(isMaskInverted({...visual,mask:{...mask,kind:'ellipse'}})).toBe(false);
  expect(isMaskInverted({...visual,mask:{...mask,width:.4}})).toBe(false);
});
