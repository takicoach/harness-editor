import {expect,it} from 'vitest';
import {fixture} from './fixtures';
import {applySequenceCommand} from './commands';
import {parseSequence,serializeSequence} from './validate';

it('persists clip audio effects without changing documents that omit them',()=>{
  const before=fixture(),clip=before.clips.find(item=>item.id==='audio')!;
  const content=clip.content;
  if(content.kind!=='audio')throw new Error('音声が必要です');
  const audioEffects={eq:{bassDb:6,trebleDb:-3},ceilingDb:-10};
  const edited=applySequenceCommand(before,{type:'update-clip',clipId:clip.id,patch:{content:{...content,audioEffects}}});
  expect(parseSequence(serializeSequence(edited)).clips.find(item=>item.id===clip.id)?.content).toEqual({...content,audioEffects});
  expect(serializeSequence(parseSequence(serializeSequence(before)))).toBe(serializeSequence(before));
  expect(()=>applySequenceCommand(before,{type:'update-clip',clipId:clip.id,patch:{
    content:{...content,audioEffects:{...audioEffects,ceilingDb:12}},
  }})).toThrow('音の効果');
});
