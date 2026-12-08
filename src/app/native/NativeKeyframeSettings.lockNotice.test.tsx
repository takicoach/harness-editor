/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {NativeKeyframeSettings} from './NativeKeyframeSettings';
import {LOCK_FIELD_NOTICE} from './editing/trackLock';
import {labDocument} from './editing/__fixtures__/lab';
import {rational as r} from '../../core/sequence/time';
afterEach(cleanup);
const clip=labDocument().clips.find(c=>c.id==='a-v')!;
const show=(lockStopped?:()=>boolean,runEnd?:()=>'committed'|'declined'|null)=>render(<NativeKeyframeSettings clip={clip} frame={10} fps={r(30)} onSeek={()=>{}} onFieldAction={async()=>false} onAction={async()=>false} lockStopped={lockStopped} runEnd={runEnd}/>);
it('キーの操作が断られた時、段のロックが原因なら「鍵を外すと反映できます」。そうでなければ今までの文', async()=>{
  const locked=show(()=>true);await act(async()=>{fireEvent.click(locked.getByText('現在の位置を記録'));});
  expect(locked.getByText(LOCK_FIELD_NOTICE)).toBeTruthy();expect(locked.queryByText(/もう一度操作/)).toBeNull();
  cleanup();const plain=show();await act(async()=>{fireEvent.click(plain.getByText('現在の位置を記録'));});
  expect(plain.getByText(/もう一度操作してください/)).toBeTruthy();
});
it.each(['committed','declined'] as const)('キーの操作が false で終わっても、終わり方が %s なら自分の失敗の文を出さない', async end=>{
  const view=show(undefined,()=>end);await act(async()=>{fireEvent.click(view.getByText('現在の位置を記録'));});
  expect(view.queryByText(/もう一度操作/)).toBeNull();expect(view.queryByText(LOCK_FIELD_NOTICE)).toBeNull();
});
it('再生中の「現在の位置を記録」は、押した時の今の位置（readFrame）に点を打つ（表示の frame は 1 秒に数回しか変わらない）', async()=>{
  let recorded:ReturnType<Parameters<Parameters<typeof NativeKeyframeSettings>[0]['onAction']>[0]>|null=null;
  const view=render(<NativeKeyframeSettings clip={clip} frame={10} readFrame={()=>45} fps={r(30)} onSeek={()=>{}} onFieldAction={async()=>true}
    onAction={async change=>{recorded=change(clip);return true;}}/>);
  await act(async()=>{fireEvent.click(view.getByText('現在の位置を記録'));});
  expect(recorded!.keyframes.map(key=>key.frame)).toEqual([r(45)]);
});
