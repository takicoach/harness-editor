/** @vitest-environment jsdom */
import {cleanup,render,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
vi.mock('./notificationHistory',()=>({reportEditorError:vi.fn()}));
vi.mock('./api',()=>({nativeRequest:vi.fn(async()=>({assets:[{assetId:'a',name:'neuro-v3-source-1080.mp4',ready:true,recommended:true}]}))}));
import {nativeRequest} from './api';
import {NativeProxyBanner} from './NativeProxyBanner';
afterEach(cleanup);

it('軽量版が使えるときは 22px のチップ「軽量版あり」と「使う」ボタン（名前は旧名のまま）を見出しに出す',async()=>{
  const onReady=vi.fn();
  const view=render(<NativeProxyBanner projectId="p" sessionId="s" revision={1} onReady={onReady}/>);
  await waitFor(()=>expect(view.getByText('軽量版あり')).toBeTruthy());
  expect(view.container.querySelector('.native-notice')).toBeNull();
  expect(view.container.querySelector('.native-proxy-chip.is-ready')).toBeTruthy();
  fireEvent.click(view.getByRole('button',{name:'軽量版でプレビューを再読み込み'}));
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(view.getByRole('button',{name:'軽量版でプレビューを再読み込み'}).textContent).toBe('使う');
});

it('offers generation for a recommended native asset before a proxy exists',async()=>{
  vi.mocked(nativeRequest).mockResolvedValueOnce({assets:[{assetId:'dji',name:'DJI.mp4',ready:false,recommended:true,reasons:['HEVC']}]});
  const view=render(<NativeProxyBanner projectId="native" sessionId="current" revision={3} onReady={vi.fn()}/>);
  await waitFor(()=>expect(view.getByText('軽量化をおすすめ')).toBeTruthy());
  expect(nativeRequest).toHaveBeenLastCalledWith('native','/proxies',undefined,expect.any(AbortSignal),{session:'current'});
  fireEvent.click(view.getByRole('button',{name:'軽量化する'}));
  await waitFor(()=>expect(nativeRequest).toHaveBeenCalledWith('native','/proxy',{sessionId:'current',assetId:'dji'}));
});

it('distinguishes a failed recommendation request from no candidates and allows rechecking',async()=>{
  vi.mocked(nativeRequest).mockRejectedValueOnce(new Error('metadata unavailable'));
  const view=render(<NativeProxyBanner projectId="native" sessionId="current" revision={3} onReady={vi.fn()}/>);
  await waitFor(()=>expect(view.getByText('軽量化に失敗')).toBeTruthy());
  fireEvent.click(view.getByRole('button',{name:'再確認'}));
  await waitFor(()=>expect(view.getByText('軽量版あり')).toBeTruthy());
  expect(view.queryByText('軽量化に失敗')).toBeNull();
});
