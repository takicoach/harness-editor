/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NativeFpsMeter, NativeFpsMeterSlot } from './NativeFpsMeter';
import { FPS_METER_KEY, saveFpsMeter } from './fpsMeter';

let frameCallbacks: FrameRequestCallback[] = [];
let renders = 0;
beforeEach(() => {
  vi.useFakeTimers();
  frameCallbacks = [];
  renders = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frameCallbacks.push(cb); return frameCallbacks.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  localStorage.removeItem(FPS_METER_KEY);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.removeItem(FPS_METER_KEY); });

/** rAF を 1 回進める（時刻は performance.now の偽物ではなく、渡す時刻で決まる）。 */
function frame(time: number) {
  const pending = frameCallbacks; frameCallbacks = [];
  vi.setSystemTime(time);
  for (const cb of pending) cb(time);
}

it('rAF の間隔から直近 1 秒の平均 fps・p95・最悪を 4 回/秒に書く（React の描き直しなし）', () => {
  vi.setSystemTime(0);
  const Probe = () => { renders++; return <NativeFpsMeter />; };
  const view = render(<Probe />);
  const meter = view.getByRole('status', { name: 'FPS メーター' });
  expect(meter.textContent).toContain('–');
  const rendersAfterMount = renders;
  // 20ms 間隔を 30 コマ、最後に 50ms を 1 コマ。
  let t = 0;
  for (let i = 0; i < 30; i++) { t += 20; frame(t); }
  t += 50; frame(t);
  act(() => { vi.advanceTimersByTime(250); });
  const text = (name: string) => meter.querySelector(`[data-fps-value="${name}"]`)!.textContent;
  // 31 個の時刻 → 30 個の間隔（20ms×29 ＋ 50ms＝630ms）。
  expect(text('fps')).toBe((30 / 0.63).toFixed(1));
  expect(text('p95')).toBe('20.0');
  expect(text('worst')).toBe('50.0');
  expect(renders).toBe(rendersAfterMount);
});

it('外すと rAF と時計を止める', () => {
  const cancel = vi.mocked(cancelAnimationFrame);
  const view = render(<NativeFpsMeter />);
  view.unmount();
  expect(cancel).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('設定が入の時だけ出る（既定は切）', () => {
  const view = render(<NativeFpsMeterSlot />);
  expect(view.queryByRole('status', { name: 'FPS メーター' })).toBeNull();
  act(() => saveFpsMeter(true));
  expect(view.getByRole('status', { name: 'FPS メーター' })).toBeTruthy();
  act(() => saveFpsMeter(false));
  expect(view.queryByRole('status', { name: 'FPS メーター' })).toBeNull();
});

it('1 秒より長い固まりは最悪に出るが、タブを隠していた間は数えない', () => {
  vi.setSystemTime(0);
  const view = render(<NativeFpsMeter />);
  const meter = view.getByRole('status', { name: 'FPS メーター' });
  const text = (name: string) => meter.querySelector(`[data-fps-value="${name}"]`)!.textContent;
  frame(16); frame(32); frame(2032); frame(2048);
  act(() => { vi.advanceTimersByTime(250); });
  expect(text('worst')).toBe('2000.0');
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  state.mockReturnValue('visible');
  frame(9000); frame(9016);
  act(() => { vi.advanceTimersByTime(250); });
  expect(text('worst')).toBe('16.0');
});
