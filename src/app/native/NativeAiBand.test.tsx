/** @vitest-environment jsdom */
import {readFileSync} from 'node:fs';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render} from '@testing-library/react';
import {NativeAiBand} from './NativeAiBand';

afterEach(cleanup);

it('閉じているときは「AI に頼む」で、押すと開く',()=>{
  const onOpen=vi.fn(),onBack=vi.fn();
  const view=render(<NativeAiBand open={false} disabled={false} onOpen={onOpen} onBack={onBack}/>);
  const button=view.getByRole('button',{name:'AI に頼む'});
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(onOpen).toHaveBeenCalledTimes(1);expect(onBack).not.toHaveBeenCalled();
});
it('開いているときは「編集画面に戻る」で、押すと直前のタブへ戻す',()=>{
  const onBack=vi.fn();
  const view=render(<NativeAiBand open disabled={false} onOpen={vi.fn()} onBack={onBack}/>);
  const button=view.getByRole('button',{name:'編集画面に戻る'});
  expect(button.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(button);
  expect(onBack).toHaveBeenCalledTimes(1);
});
it('aria-controls は付けない',()=>{
  const view=render(<NativeAiBand open={false} disabled={false} onOpen={vi.fn()} onBack={vi.fn()}/>);
  expect(view.getByRole('button',{name:'AI に頼む'}).getAttribute('aria-controls')).toBeNull();
});
it('busy の間は押せない',()=>{
  const view=render(<NativeAiBand open={false} disabled onOpen={vi.fn()} onBack={vi.fn()}/>);
  expect((view.getByRole('button',{name:'AI に頼む'}) as HTMLButtonElement).disabled).toBe(true);
});

const workspace=readFileSync('src/app/native/NativeWorkspace.tsx','utf8');
it('AI は右欄のタブに混ぜず、右端の縦タブ（O7）の AI ボタンから開く',()=>{
  expect(workspace).not.toContain("{value:'ai',label:'AI',controls:'native-panel-ai'}");
  expect(workspace).not.toContain('<NativeAiBand');
  expect(workspace).toContain('<NativeActivityBar');
  expect(workspace).toContain('native-panel-ai');
});

it('鋼の帯: 帯そのものが button で、閉じている間は動く縁の canvas を持つ（全タブ・2026-11-29）',()=>{
  const view=render(<NativeAiBand open={false} disabled={false} onOpen={vi.fn()} onBack={vi.fn()}/>);
  const closedBand=view.container.querySelector('.native-ai-band')!;
  expect(closedBand.tagName).toBe('BUTTON');
  expect(closedBand.hasAttribute('data-steel-ai')).toBe(true);
  expect(closedBand.querySelector('canvas[data-steel-ai-rim]')).not.toBeNull();
  expect(closedBand.textContent).toBe('AIに頼む');
  view.rerender(<NativeAiBand open disabled={false} onOpen={vi.fn()} onBack={vi.fn()}/>);
  const openBand=view.container.querySelector('.native-ai-band')!;
  expect(openBand.getAttribute('aria-label')).toBe('編集画面に戻る');
  expect(openBand.querySelector('canvas')).toBeNull();
});

it('古い緑の帯の星・見出しは無い',()=>{
  const view=render(<NativeAiBand open={false} disabled={false} onOpen={vi.fn()} onBack={vi.fn()}/>);
  expect(view.container.querySelectorAll('.native-ai-band-star,.native-ai-band-main,.native-ai-band-caption').length).toBe(0);
  const css=['native-restoration.css','native-mg.css'].map(name=>readFileSync(`src/app/native/${name}`,'utf8')).join('\n');
  expect(css).not.toMatch(/native-ai-band-(?:star|stars|main|caption|arrow)\b|native-ai-twinkle/);
});

const restorationCss=readFileSync('src/app/native/native-restoration.css','utf8');
it('帯専用の :focus-visible 規則がある',()=>{
  expect(restorationCss).toMatch(/\.native-ai-band:focus-visible\s*\{/);
});
