import {expect,it} from 'vitest';
import {loadStoredRenderOptions,saveStoredRenderOptions,loadNamedVideoPresets,saveNamedVideoPreset,PRESET_STORAGE_KEY} from './renderPresetStorage';
import {loadStoredRenderOptions as legacyLoad} from '../app/panels/ExportDialog';

it('keeps native remembered fields readable by existing legacy callers',()=>{
  const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  saveStoredRenderOptions({resolution:'720p',quality:'light'},storage);
  expect(PRESET_STORAGE_KEY).toBe('sme:render-preset');
  expect(legacyLoad(storage)).toEqual({resolution:'720p',quality:'light'});
});
it('preserves valid legacy ducking but removes project-specific filenames on read',()=>{
  const storage={getItem:()=>JSON.stringify({resolution:'1080p',quality:'standard',outputName:'other.mp4',ducking:{enabled:true,strength:'strong'}})};
  expect(loadStoredRenderOptions(storage)).toEqual({resolution:'1080p',quality:'standard',ducking:{enabled:true,strength:'strong'}});
});
it('uses the established defaults for absent or corrupt preferences and tolerates denied access',()=>{
  for(const value of [null,'{bad','{"resolution":"4K","quality":"high"}'])expect(loadStoredRenderOptions({getItem:()=>value})).toEqual({resolution:'full',quality:'high'});
  expect(loadStoredRenderOptions({getItem:()=>{throw new Error('denied');}})).toEqual({resolution:'full',quality:'high'});
  expect(()=>saveStoredRenderOptions({resolution:'full',quality:'high'},{setItem:()=>{throw new Error('denied');}})).not.toThrow();
});
it('stores named format and bitrate alongside the existing remembered render settings', () => {
  const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  saveStoredRenderOptions({resolution:'full',quality:'high',ducking:{enabled:true,strength:'mid'}},storage);
  const selected={resolution:'1080p',quality:'standard',container:'mov',bitrateMbps:12} as const;
  expect(saveNamedVideoPreset(' 発表会 ',selected,storage)).toBe(true);
  expect(saveNamedVideoPreset('発表会',{...selected,bitrateMbps:24},storage)).toBe(false);
  saveStoredRenderOptions({resolution:'720p',quality:'light'},storage);
  expect(loadNamedVideoPresets(storage)).toEqual([{name:'発表会',settings:selected}]);
  expect(legacyLoad(storage)).toEqual({resolution:'720p',quality:'light'});
  expect([...values.keys()]).toEqual([PRESET_STORAGE_KEY]);
});

it.each(['{壊れた','[]','null'])('recovers last-used settings after unreadable storage %s',raw=>{
  let record=raw;
  const storage={getItem:()=>record,setItem:(_key:string,value:string)=>{record=value;}};
  saveStoredRenderOptions({resolution:'720p',quality:'light'},storage);
  expect(loadStoredRenderOptions(storage)).toEqual({resolution:'720p',quality:'light'});
  expect(record).toBe('{"resolution":"720p","quality":"light"}');
});
