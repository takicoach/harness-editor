/** @vitest-environment jsdom */
import {cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {NativeActivityBar} from './NativeActivityBar';
import {railToggle} from './activityBar';
import {AI_TOOL_STORAGE_KEY} from '../panels/aiToolSwitcher';
afterEach(()=>{cleanup();localStorage.clear();});

const TABS=[
  {value:'transcript',label:'字幕一覧',controls:'native-panel-transcript',count:12},
  {value:'script',label:'台本',controls:'native-panel-transcript'},
  {value:'properties',label:'調整',controls:'native-panel-properties'},
] as const;

describe('railToggle（選んでいるタブで畳む・畳んだ時に押すと開く）',()=>{
  it('開いている時に別のタブを押すとそのタブへ',()=>{
    expect(railToggle({tab:'properties',hidden:false},'script',true)).toEqual({tab:'script',hidden:false});
  });
  it('選んでいるタブを押すと右欄を畳む（タブは覚えたまま）',()=>{
    expect(railToggle({tab:'properties',hidden:false},'properties',true)).toEqual({tab:'properties',hidden:true});
    expect(railToggle({tab:'ai',hidden:false},'ai',true)).toEqual({tab:'ai',hidden:true});
  });
  it('畳んでいる時に押すとそのタブで開く（前と同じタブでも開く）',()=>{
    expect(railToggle({tab:'properties',hidden:true},'properties',true)).toEqual({tab:'properties',hidden:false});
    expect(railToggle({tab:'properties',hidden:true},'ai',true)).toEqual({tab:'ai',hidden:false});
  });
  it('畳めない配置では、選んでいるタブを押しても変えない',()=>{
    const state={tab:'mixer',hidden:false} as const;
    expect(railToggle(state,'mixer',false)).toBe(state);
    expect(railToggle(state,'properties',false)).toEqual({tab:'properties',hidden:false});
  });
});

describe('NativeActivityBar',()=>{
  it('右パネルのタブは縦の tablist。選んだタブだけ aria-selected、名前はツールチップで左に出す',()=>{
    const view=render(<NativeActivityBar tabs={TABS} selected="properties" onSelect={vi.fn()} ai={{busy:false}}/>);
    const list=view.getByRole('tablist',{name:'右パネル'});
    expect(list.getAttribute('aria-orientation')).toBe('vertical');
    const tabs=view.getAllByRole('tab');
    expect(tabs.map(tab=>tab.getAttribute('aria-label'))).toEqual(['字幕一覧','台本','調整']);
    expect(view.getByRole('tab',{name:'調整'}).getAttribute('aria-selected')).toBe('true');
    expect(view.getByRole('tab',{name:'調整'}).getAttribute('aria-controls')).toBe('native-panel-properties');
    expect(view.getByRole('tab',{name:'台本'}).getAttribute('data-tooltip')).toBe('台本');
    expect(view.getByRole('tab',{name:'台本'}).getAttribute('data-tooltip-side')).toBe('left');
    expect(view.getByRole('tab',{name:'字幕一覧'}).getAttribute('data-tooltip')).toBe('字幕一覧 12 件');
    expect(view.container.querySelector('.native-activity-count')?.textContent).toBe('12');
  });
  it('畳んでいる時（selected=null）はどのタブも選ばない。押すとそのタブの値を知らせる',()=>{
    const onSelect=vi.fn();
    const view=render(<NativeActivityBar tabs={TABS} selected={null} onSelect={onSelect} ai={{busy:false}}/>);
    expect(view.getAllByRole('tab').every(tab=>tab.getAttribute('aria-selected')==='false')).toBe(true);
    fireEvent.click(view.getByRole('tab',{name:'台本'}));
    expect(onSelect).toHaveBeenLastCalledWith('script');
    fireEvent.click(view.getByRole('button',{name:'AI に頼む'}));
    expect(onSelect).toHaveBeenLastCalledWith('ai');
  });
  it('AI は区切りの下の開閉ボタン。いつもリキッドメタルの縁（ホームの「AI に頼む」と同じ作り）で、中は上から「AI」・各社の丸・縦書きの社名',()=>{
    const view=render(<NativeActivityBar tabs={TABS} selected="ai" onSelect={vi.fn()} ai={{busy:false}}/>);
    const ai=view.getByRole('button',{name:'AI に頼む'});
    expect(ai.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('[role=separator]')).not.toBeNull();
    // 待機中も縁の canvas と鋼の印を持つ（縁は steelRims.ts が描く）。
    expect(ai.hasAttribute('data-steel-ai')).toBe(true);
    expect(ai.querySelector('canvas[data-steel-ai-rim]')?.getAttribute('aria-hidden')).toBe('true');
    const parts=[...ai.children].filter(child=>child.tagName!=='CANVAS').map(child=>child.classList.contains('ai-mark')?'dot':child.className);
    expect(parts).toEqual(['native-activity-ai-label','dot','native-activity-ai-name']);
    expect(ai.querySelector('.native-activity-ai-label')!.textContent).toBe('AI');
    expect(ai.querySelector('.ai-mark')!.getAttribute('width')).toBe('8');
    expect(ai.querySelector('.native-activity-ai-name')!.textContent).toBe('Claude');
    expect(ai.getAttribute('aria-description')).toBe('Claude');
    expect(ai.getAttribute('data-tooltip')).toBe('AI に頼む（Claude）');
    view.rerender(<NativeActivityBar tabs={TABS} selected="properties" onSelect={vi.fn()} ai={{busy:true}}/>);
    expect(ai.getAttribute('aria-expanded')).toBe('false');
    expect(ai.getAttribute('data-working')).toBe('true');
    expect(ai.querySelector('canvas[data-steel-ai-rim]')).not.toBeNull();
    expect(ai.getAttribute('aria-description')).toBe('Claude・作業中');
    expect(ai.getAttribute('data-tooltip')).toBe('AI に頼む（Claude・作業中）');
  });
  it('社名は AI_TOOL_NAMES の名前を 1 行の縦書きで（長い名前も同じ扱い・折り返さない）',()=>{
    for(const [tool,name] of [['codex','Codex'],['antigravity','Antigravity']] as const){
      localStorage.setItem(AI_TOOL_STORAGE_KEY,tool);
      const view=render(<NativeActivityBar tabs={TABS} selected={null} onSelect={vi.fn()} ai={{busy:false}}/>);
      const label=view.container.querySelector('.native-activity-ai-name');
      expect(label?.textContent).toBe(name);
      expect(label?.querySelector('br')).toBeNull();
      view.unmount();
    }
  });
  it('AI の印は AI タブで選んだ AI（sme.aiTool）',()=>{
    localStorage.setItem(AI_TOOL_STORAGE_KEY,'codex');
    const view=render(<NativeActivityBar tabs={TABS} selected={null} onSelect={vi.fn()} ai={{busy:false}}/>);
    expect(view.container.querySelector('.ai-mark')?.getAttribute('data-tool')).toBe('codex');
    // 丸だけでは誰か分からないので、ツールチップに各社名を出す（読み上げ名は「AI に頼む」のまま）。
    expect(view.getByRole('button',{name:'AI に頼む'}).getAttribute('data-tooltip')).toBe('AI に頼む（Codex）');
  });
  it('サムネの画面（aiOnly）はタブを出さず AI だけ（履歴の押し口を渡さない）',()=>{
    const view=render(<NativeActivityBar tabs={TABS} aiOnly selected={null} onSelect={vi.fn()} ai={{busy:false}}/>);
    expect(view.queryByRole('tablist')).toBeNull();
    expect(view.getByRole('button',{name:'AI に頼む'})).toBeTruthy();
    expect(view.queryByRole('button',{name:'履歴'})).toBeNull();
  });
  it('履歴（束 D2）は下に寄せた開閉ボタン。開いている間は aria-expanded、押すと onHistory',()=>{
    const onHistory=vi.fn();
    const view=render(<NativeActivityBar tabs={TABS} selected="history" onSelect={vi.fn()} ai={{busy:false}} onHistory={onHistory}/>);
    const history=view.getByRole('button',{name:'履歴'});
    expect(history.getAttribute('aria-expanded')).toBe('true');
    expect(history.getAttribute('data-tooltip')).toBe('履歴');
    expect(view.getAllByRole('tab').every(tab=>tab.getAttribute('aria-selected')==='false')).toBe(true);
    fireEvent.click(history);
    expect(onHistory).toHaveBeenCalledTimes(1);
    view.rerender(<NativeActivityBar tabs={TABS} selected="properties" onSelect={vi.fn()} ai={{busy:false}} onHistory={onHistory}/>);
    expect(history.getAttribute('aria-expanded')).toBe('false');
  });
  it('上下の矢印でタブの間を移る（選ぶのは押した時だけ）',()=>{
    const onSelect=vi.fn();
    const view=render(<NativeActivityBar tabs={TABS} selected="transcript" onSelect={onSelect}/>);
    const first=view.getByRole('tab',{name:'字幕一覧'});
    first.focus();
    fireEvent.keyDown(first,{key:'ArrowDown'});
    expect(document.activeElement).toBe(view.getByRole('tab',{name:'台本'}));
    fireEvent.keyDown(document.activeElement!,{key:'End'});
    expect(document.activeElement).toBe(view.getByRole('tab',{name:'調整'}));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
