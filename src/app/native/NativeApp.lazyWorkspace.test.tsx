/** @vitest-environment jsdom */
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {NativeApp} from './NativeApp';

// 編集画面は後読み。その塊を読めなかった時（配布物の欠け・通信の失敗）に、画面全体を白くしない。
vi.mock('./NativeWorkspace',()=>{throw new Error('chunk load failed');});
vi.mock('./aiTerminalDock',()=>({AiTerminalDock:({children}:{children:unknown})=>children}));
vi.mock('../useProjectsWatch',()=>({useProjectsWatch:()=>{}}));
vi.mock('../layout/useTheme',()=>({useTheme:()=>({theme:'dark',toggle:()=>{}})}));
const reload=vi.fn();
beforeEach(()=>{history.replaceState(null,'','/?project=broken');reload.mockReset();
  vi.stubGlobal('location',Object.assign(new URL('http://localhost/?project=broken'),{reload}));
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>({ok:true,json:async()=>(String(url).startsWith('/api/config')?{tutorialEnabled:false}:{projects:[]})})));
  vi.spyOn(console,'error').mockImplementation(()=>{});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('shows a reload button instead of a blank window when the editing workspace cannot be loaded',async()=>{
  render(<NativeApp/>);
  const button=await screen.findByRole('button',{name:'再読み込み'});
  expect(screen.getByRole('alert').textContent).toContain('読み込めませんでした');
  fireEvent.click(button);
  expect(reload).toHaveBeenCalledTimes(1);
});
