/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { lazy } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeDeferredPanel, NativeDeferredReload } from './NativeDeferredPanel';

afterEach(cleanup);

it('contains a rejected lazy module and keeps sibling controls available', async () => {
  let rejectImport!: (reason: Error) => void;
  const BrokenPanel = lazy(() => new Promise<never>((_, reject) => { rejectImport = reject; }));
  const reload = vi.fn(), save = vi.fn();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    render(<>
      <button onClick={save}>保存</button>
      <NativeDeferredPanel onReload={reload} pending={<p>読み込んでいます。</p>}><BrokenPanel /></NativeDeferredPanel>
      <NativeDeferredPanel><button>他のパネル</button></NativeDeferredPanel>
    </>);
    expect(screen.getByText('読み込んでいます。')).toBeTruthy();
    await act(async () => rejectImport(new Error('test module unavailable')));
    expect((await screen.findByRole('alert')).textContent).toContain('読み込めませんでした');
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('button', { name: '他のパネル' })).toBeTruthy();
    expect(reload).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  } finally {
    consoleError.mockRestore();
  }
});

it('waits for saved input and never reloads after a refused save', async () => {
  const BrokenPanel = lazy(() => Promise.reject(new Error('test module unavailable')));
  let finishSave!: (saved:boolean) => void;
  const save = vi.fn(() => new Promise<boolean>(resolve => { finishSave=resolve; }));
  const reload = vi.fn();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    render(<NativeDeferredReload.Provider value={{save,reload}}>
      <NativeDeferredPanel><BrokenPanel /></NativeDeferredPanel>
    </NativeDeferredReload.Provider>);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button',{name:'再読み込み'}));
    expect(save).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    await act(async()=>finishSave(false));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'再読み込み'}));
    await act(async()=>finishSave(true));
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    consoleError.mockRestore();
  }
});
