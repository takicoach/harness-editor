import {expect,it} from 'vitest';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {applySequenceCommand} from './commands';
import {fixture} from './fixtures';
import {parseSequence,serializeSequence} from './validate';

it('keeps optional chroma settings in the same document format and rejects malformed settings',()=>{
  const original=fixture(),visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),keyframes:[],opacity:1};
  const chromaKey={color:'#00ff00',tolerance:12,feather:5};
  const command={type:'update-clip' as const,clipId:'video',patch:{visual:{...visual,chromaKey}}};
  const edited=applySequenceCommand(original,command);
  const reopened=parseSequence(serializeSequence(edited));
  expect(reopened.schemaVersion).toBe(original.schemaVersion);
  expect(reopened.clips.find(clip=>clip.id==='video')?.visual?.chromaKey).toEqual(chromaKey);
  for(const invalid of [{color:'#0f0'},{tolerance:101},{feather:-1}]){
    expect(()=>applySequenceCommand(original,{...command,patch:{visual:{...visual,chromaKey:{...chromaKey,...invalid}}}})).toThrow(/抜く色/);
  }
  expect(()=>applySequenceCommand(original,{...command,clipId:'telop'})).toThrow(/抜く色/);
});
