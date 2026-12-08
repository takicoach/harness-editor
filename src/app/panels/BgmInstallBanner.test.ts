/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { BgmInstallBanner, shouldShowBgmInstallWarning } from './BgmInstallBanner';

describe('shouldShowBgmInstallWarning', () => {
  it('BGM クリップがあり未導入なら警告する', () => {
    expect(shouldShowBgmInstallWarning(1, false)).toBe(true);
    expect(shouldShowBgmInstallWarning(3, false)).toBe(true);
  });

  it('BGM クリップが無ければ警告しない', () => {
    expect(shouldShowBgmInstallWarning(0, false)).toBe(false);
  });

  it('導入済みなら（BGM があっても）警告しない', () => {
    expect(shouldShowBgmInstallWarning(2, true)).toBe(false);
    expect(shouldShowBgmInstallWarning(0, true)).toBe(false);
  });
});

afterEach(cleanup);

it('R-2: shows the missing-export warning and a working install action for an uninstalled BGM clip', () => {
  const onInstall = vi.fn();
  const props = { installing: false, busy: false, dirty: false, error: null, onInstall };
  const view = render(shouldShowBgmInstallWarning(1, false) ? createElement(BgmInstallBanner, props) : null);
  expect(view.getByRole('status').textContent).toContain('最終書き出し（remotion render）に反映されません');
  fireEvent.click(view.getByRole('button', { name: 'BGM 機能を導入' }));
  expect(onInstall).toHaveBeenCalledTimes(1);
  view.rerender(shouldShowBgmInstallWarning(1, true) ? createElement(BgmInstallBanner, props) : null);
  expect(view.queryByRole('status')).toBeNull();
});

it('R-2: keeps the export warning visible while requiring unsaved edits to be saved before installation', () => {
  const onInstall = vi.fn();
  const view = render(createElement(BgmInstallBanner, { installing: false, busy: false, dirty: true, error: null, onInstall }));
  expect(view.getByRole('status').textContent).toContain('反映されません');
  expect(view.getByText('導入前に編集を保存してください。')).toBeTruthy();
  const button = view.getByRole('button', { name: 'BGM 機能を導入' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(onInstall).not.toHaveBeenCalled();
});
