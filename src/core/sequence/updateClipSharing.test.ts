import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import type {SequenceDocument} from './model';
import {sequenceContentBytes} from './validate';

const edit={type:'update-clip' as const,clipId:'telop',patch:{name:'新しい字幕',content:{kind:'telop' as const,data:{text:'新しい字幕'}}}};
/** 全体を複製して同じ編集をした文書（従来の update-clip の結果）。 */
function cloned(doc:SequenceDocument):SequenceDocument{
  const copy=structuredClone(doc),clip=copy.clips.find(c=>c.id==='telop')!;
  if(clip.content.kind!=='telop')throw new Error('fixture の telop が字幕ではありません');
  clip.name='新しい字幕';clip.content={...clip.content,data:{...clip.content.data,text:'新しい字幕'}};
  return copy;
}

it('shares everything but the edited clip in a document without speed data, and leaves the input untouched',()=>{
  const doc=fixture(),before=JSON.stringify(doc),next=applySequenceCommand(doc,edit);
  expect(JSON.stringify(doc)).toBe(before);
  next.clips.forEach((clip,index)=>{if(clip.id==='telop')expect(clip).not.toBe(doc.clips[index]);else expect(clip).toBe(doc.clips[index]);});
  expect(next.clips).not.toBe(doc.clips);
  expect(next.assets).toBe(doc.assets);
  expect(next.tracks).toBe(doc.tracks);
  expect(next.transcripts).toBe(doc.transcripts);
  expect(sequenceContentBytes(next)).toBe(sequenceContentBytes(cloned(doc)));
  expect(next.revision).toBe(doc.revision+1);
});

it.each([
  ['speed',()=>applySequenceCommand(fixture(),{type:'register-native-speed',groupId:'speed',mainClipIds:['video'],mainAudioBindings:[{audioClipId:'audio',providerId:'video'}]})],
  ['insertOwnSpeed',()=>{const input=fixture();delete input.clips[2]!.anchor;return applySequenceCommand(input,{type:'register-native-insert-own-speed',clipId:'video',linked:true});}],
] as const)('still copies the whole document when it carries %s data',(key,make)=>{
  const doc=make(),before=JSON.stringify(doc);
  expect(doc[key]).toBeDefined();
  const next=applySequenceCommand(doc,edit);
  expect(JSON.stringify(doc)).toBe(before);
  expect(next.assets).not.toBe(doc.assets);
  expect(next.clips.some((clip,index)=>clip===doc.clips[index])).toBe(false);
});
