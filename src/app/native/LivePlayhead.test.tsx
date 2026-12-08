/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createPlayheadStore } from './playheadStore';
import { LiveFrame, usePlayheadSelector } from './LivePlayhead';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('LiveFrame（再生位置に追従する欄だけを小さく描き直す）', () => {
  it('入れ物が無い時は親から渡された確定の値をそのまま使う', () => {
    const view = render(<LiveFrame frame={12}>{frame => <span data-testid="f">{frame}</span>}</LiveFrame>);
    expect(view.getByTestId('f').textContent).toBe('12');
  });

  it('止まっている時は入れ物の値を即座に、再生中は間引いて渡し、親は描き直さない', () => {
    vi.useFakeTimers();
    const store = createPlayheadStore(0);
    let parentRenders = 0, childRenders = 0;
    const Parent = () => { parentRenders++; return <LiveFrame store={store} frame={0} hz={10}>{frame => { childRenders++; return <span data-testid="f">{frame}</span>; }}</LiveFrame>; };
    const view = render(<Parent />);
    act(() => store.set(5));
    expect(view.getByTestId('f').textContent).toBe('5');
    act(() => store.setPlaying(true));
    const before = childRenders;
    // 60 コマ/秒で 1 秒
    for (let i = 1; i <= 60; i++) act(() => { vi.advanceTimersByTime(1000 / 60); store.set(100 + i); });
    act(() => { vi.advanceTimersByTime(200); });
    expect(view.getByTestId('f').textContent).toBe('160');
    expect(childRenders - before).toBeLessThanOrEqual(12);
    expect(childRenders - before).toBeGreaterThanOrEqual(8);
    act(() => store.set(161));
    act(() => store.setPlaying(false));
    expect(view.getByTestId('f').textContent).toBe('161');
    expect(parentRenders).toBe(1);
  });
});

describe('LiveFrame active=false（隠れている欄）', () => {
  it('購読せず確定の値を渡し、表に出たら入れ物の今の値', () => {
    const store = createPlayheadStore(0);
    const view = render(<LiveFrame store={store} frame={3} active={false}>{frame => <span data-testid="f">{frame}</span>}</LiveFrame>);
    act(() => store.set(40));
    expect(view.getByTestId('f').textContent).toBe('3');
    view.rerender(<LiveFrame store={store} frame={3} active>{frame => <span data-testid="f">{frame}</span>}</LiveFrame>);
    expect(view.getByTestId('f').textContent).toBe('40');
  });
});

describe('usePlayheadSelector（再生位置で変わる判定は、値が変わった時だけ描き直す）', () => {
  it('選んだ値が同じ間は描き直さない', () => {
    const store = createPlayheadStore(0);
    let renders = 0;
    const Probe = () => { renders++; const owner = usePlayheadSelector(store, 0, frame => frame < 100 ? 'a' : 'b'); return <span data-testid="o">{owner}</span>; };
    const view = render(<Probe />);
    act(() => store.setPlaying(true));
    const before = renders;
    for (let i = 1; i < 100; i++) act(() => store.set(i));
    expect(renders).toBe(before);
    act(() => store.set(100));
    expect(view.getByTestId('o').textContent).toBe('b');
    expect(renders).toBe(before + 1);
  });

  it('入れ物が無い時は確定の値で選ぶ', () => {
    const Probe = ({ frame }: { frame: number }) => <span data-testid="o">{usePlayheadSelector(undefined, frame, at => at * 2)}</span>;
    const view = render(<Probe frame={4} />);
    expect(view.getByTestId('o').textContent).toBe('8');
    view.rerender(<Probe frame={5} />);
    expect(view.getByTestId('o').textContent).toBe('10');
  });
});
