/** @vitest-environment jsdom */
import {useEffect} from 'react';
import {cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AiTerminalDock,AiTerminalHold,AiTerminalSlot} from './aiTerminalDock';
import type {AiFocusHandle} from '../useAiFocus';

const terminal=vi.hoisted(()=>({mounts:0,unmounts:0,focus:null as AiFocusHandle|null}));
vi.mock('../panels/AiTerminal',()=>({AiTerminal:({focus}:{focus:AiFocusHandle})=>{
  terminal.focus=focus;
  useEffect(()=>{terminal.mounts++;return()=>{terminal.unmounts++;};},[]);
  return <div data-testid="ai-term"/>;
}}));
const focus=(projectId:string):AiFocusHandle=>({pageId:'page',screen:null,beat:()=>({pageId:'page',seq:1,screen:{projectId} as never})});
beforeEach(()=>{terminal.mounts=0;terminal.unmounts=0;terminal.focus=null;});
afterEach(cleanup);

it('受け口が別の部品へ移っても（同じ描画の中）端末は作り直さず、箱を新しい受け口へ移す。起動の時は今の受け口の画面を渡す',()=>{
  const view=render(<AiTerminalDock><div key="a" data-host="a"><AiTerminalSlot focus={focus('a')}/></div></AiTerminalDock>);
  expect(view.container.querySelector('[data-host="a"] [data-testid="ai-term"]')).not.toBeNull();
  view.rerender(<AiTerminalDock><div key="b" data-host="b"><AiTerminalSlot focus={focus('b')}/></div></AiTerminalDock>);
  expect(view.container.querySelector('[data-host="b"] [data-testid="ai-term"]')).not.toBeNull();
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,0]);
  expect(terminal.focus!.beat().screen).toEqual({projectId:'b'});
});

it('受け口が無くなれば端末を外し、terminalKey が変われば作り直す（編集指示で AI を起動した時の今までの動き）',()=>{
  const view=render(<AiTerminalDock><AiTerminalSlot focus={focus('a')} terminalKey={0}/></AiTerminalDock>);
  view.rerender(<AiTerminalDock><AiTerminalSlot focus={focus('a')} terminalKey={1}/></AiTerminalDock>);
  expect([terminal.mounts,terminal.unmounts]).toEqual([2,1]);
  view.rerender(<AiTerminalDock>{null}</AiTerminalDock>);
  expect(view.queryByTestId('ai-term')).toBeNull();
  expect([terminal.mounts,terminal.unmounts]).toEqual([2,2]);
});

it('AiTerminalDock の外では、今までどおりその場に端末を置く',()=>{
  const view=render(<div data-host="x"><AiTerminalSlot focus={focus('a')}/></div>);
  expect(view.container.querySelector('[data-host="x"] [data-testid="ai-term"]')).not.toBeNull();
});

it('読み込みの間の預かり（AiTerminalHold）があれば、受け口が一度無くなっても端末を外さず、次の受け口へ移す（ホームから初めて案件を開く時）',()=>{
  const view=render(<AiTerminalDock><div key="home"><AiTerminalSlot focus={focus('home')}/></div></AiTerminalDock>);
  view.rerender(<AiTerminalDock><AiTerminalHold key="hold"/></AiTerminalDock>);
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,0]);
  view.rerender(<AiTerminalDock><div key="ws" data-host="ws"><AiTerminalSlot focus={focus('ws')}/></div></AiTerminalDock>);
  expect(view.container.querySelector('[data-host="ws"] [data-testid="ai-term"]')).not.toBeNull();
  expect([terminal.mounts,terminal.unmounts]).toEqual([1,0]);
  expect(terminal.focus!.beat().screen).toEqual({projectId:'ws'});
});

it('端末がまだ無い時の預かりは、端末を起動しない',()=>{
  const view=render(<AiTerminalDock><AiTerminalHold/></AiTerminalDock>);
  expect(view.queryByTestId('ai-term')).toBeNull();
  expect(terminal.mounts).toBe(0);
});
