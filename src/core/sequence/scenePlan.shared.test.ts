import {expect,it} from 'vitest';
import {ScenePlan,scenePlanFor} from './scenePlan';
import {fixture} from './fixtures';
import {applySequenceCommand} from './commands';
import {parseSequence,serializeSequence} from './validate';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';

it('round-trips the four crop edges through the scene plan and rejects invalid amounts',()=>{
  const document=fixture(), crop={top:20,right:10,bottom:0,left:25};
  const visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],crop};
  const command={type:'update-clip' as const,clipId:'video',patch:{visual}};
  const saved=parseSequence(serializeSequence(applySequenceCommand(document,command)));
  expect(scenePlanFor(saved).frame(0).visuals.find(item=>item.clip.id==='video')?.clip.visual?.crop).toEqual(crop);
  expect(()=>applySequenceCommand(document,{...command,patch:{visual:{...visual,crop:{...crop,left:101}}}})).toThrow();
});

it('keeps disabled clips in the saved timeline but excludes them from the shared visual and audio render plan',()=>{
  const before=fixture(), audio=before.clips.find(clip=>clip.content.kind==='audio')!;
  const after=applySequenceCommand(before,{type:'batch',commands:['video',audio.id].map(clipId=>({type:'update-clip',clipId,patch:{enabled:false}}))});
  const saved=parseSequence(serializeSequence(after)), plan=scenePlanFor(saved);
  expect(saved.schemaVersion).toBe(before.schemaVersion);
  expect(saved.clips.filter(clip=>clip.enabled===false)).toHaveLength(2);
  expect(plan.frame(0).visuals.some(visual=>visual.clip.id==='video')).toBe(false);
  expect(plan.audibleClips.some(clip=>clip.id===audio.id)).toBe(false);
  expect(plan.audioGain(saved.clips.find(clip=>clip.id===audio.id)!,0)).toBe(0);
});
it('one plan per document object; a temporary document with the same id and revision gets its own (設計 §2-5)',()=>{
  const document=fixture(),plan=scenePlanFor(document);
  expect(scenePlanFor(document)).toBe(plan);expect(plan).toBeInstanceOf(ScenePlan);expect(Object.isFrozen(plan.document)).toBe(true);
  const temporary={...document,clips:document.clips.map(c=>c.id==='video'?{...c,name:'試し'}:c)};
  expect([temporary.id,temporary.revision]).toEqual([document.id,document.revision]);
  const other=scenePlanFor(temporary);expect(other).not.toBe(plan);expect(other.document.clips.find(c=>c.id==='video')!.name).toBe('試し');
});
