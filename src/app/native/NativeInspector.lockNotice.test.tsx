/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {NativeInspector} from './NativeInspector';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';

afterEach(cleanup);
const SAVE_FAILURE='変更を保存できませんでした。内容を確認して、もう一度入力してください。';

function fixture():SequenceDocument {
  return {schemaVersion:2,id:'doc',name:'fixture',revision:1,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:30,
    background:'#000000',assets:[],tracks:[{id:'track',name:'図形',kind:'visual',enabled:true}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
    clips:[{id:'clip',trackId:'track',name:'図形',startFrame:0,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},
      content:{kind:'shape',data:{kind:'rect',x1:0,y1:0,x2:1,y2:1,color:'#ffffff',thickness:'medium'}},
      visual:{layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,keyframes:[]}}]};
}

function inspector(onCommand:()=>Promise<boolean>,initialLockStopped?:()=>boolean,runEnd?:()=>'committed'|'declined'|null){
  const doc=fixture();
  const element=(lockStopped=initialLockStopped)=><NativeInspector projectId="fixture" document={doc} readDocument={()=>doc} frame={10}
    onSeek={()=>{}} selected={['clip']} disabled={false} bypassLut={false} onBypass={()=>{}}
    onCommand={onCommand} onUploadLut={()=>{}} onPrepareTextStyles={async()=>true} lockStopped={lockStopped} runEnd={runEnd}/>;
  const view=render(element());
  return {...view,element,doc};
}

async function changePosition(view:ReturnType<typeof inspector>,value='25'){
  await act(async()=>{
    const input=view.getByLabelText('レイヤーの横位置（%）');
    fireEvent.change(input,{target:{value}});fireEvent.blur(input);
  });
}

it('does not show a save/re-entry error when the inspector command was stopped by a track lock',async()=>{
  const dispatch=vi.fn(async()=>false),view=inspector(dispatch,()=>true);
  await changePosition(view);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(view.queryByText(SAVE_FAILURE)).toBeNull();
  expect(view.queryByRole('alert')).toBeNull();
  expect(view.getByLabelText('レイヤーの横位置（%）')).toHaveProperty('value','0');
});

it('keeps the existing save error for an ordinary false result',async()=>{
  const dispatch=vi.fn(async()=>false),view=inspector(dispatch);
  await changePosition(view);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(view.getByText(SAVE_FAILURE)).toBeTruthy();
});

it.each([{initial:false,current:true},{initial:true,current:false}])('reads the latest lockStopped callback after rerender ($initial → $current)',async({initial,current})=>{
  const view=inspector(async()=>false,()=>initial);
  view.rerender(view.element(()=>current));
  await changePosition(view);
  expect(!!view.queryByText(SAVE_FAILURE)).toBe(!current);
});

it('does not hide a real exception after a lock refusal leaves the lock status true',async()=>{
  const dispatch=vi.fn<()=>Promise<boolean>>().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('接続が切れました。'));
  const view=inspector(dispatch,()=>true);
  await changePosition(view);await changePosition(view,'50');
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(view.getByText('接続が切れました。')).toBeTruthy();
});

it('reports even an undefined rejection after a lock refusal instead of treating it as another false result',async()=>{
  const dispatch=vi.fn<()=>Promise<boolean>>().mockResolvedValueOnce(false).mockRejectedValueOnce(undefined);
  const view=inspector(dispatch,()=>true);
  await changePosition(view);await changePosition(view,'50');
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(view.getByText(SAVE_FAILURE)).toBeTruthy();
});

it.each(['committed','declined'] as const)('does not show a save error when the command ended false as %s',async end=>{
  const dispatch=vi.fn(async()=>false),view=inspector(dispatch,undefined,()=>end);
  await changePosition(view);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(view.queryByText(SAVE_FAILURE)).toBeNull();
});
