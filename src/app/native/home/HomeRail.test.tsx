/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeRail } from './HomeRail';
import { homeRailViews, railFocusIndex } from './homeRailModel';

afterEach(cleanup);

describe('homeRailModel', () => {
  it('上から 案件・スライド・サムネ・素材置場。作業は旗が立つまで出さない', () => {
    expect(homeRailViews(false).map(item => item.label)).toEqual(['案件', 'スライド', 'サムネ', '素材置場']);
    expect(homeRailViews(true).map(item => item.label)).toEqual(['案件', 'スライド', 'サムネ', '素材置場', '作業']);
  });
  it('↑↓ は端で回り、Home・End は端へ、ほかのキーは動かさない', () => {
    expect(railFocusIndex('ArrowDown', 5, 6)).toBe(0);
    expect(railFocusIndex('ArrowUp', 0, 6)).toBe(5);
    expect(railFocusIndex('Home', 3, 6)).toBe(0);
    expect(railFocusIndex('End', 1, 6)).toBe(5);
    expect(railFocusIndex('ArrowLeft', 1, 6)).toBeNull();
    expect(railFocusIndex('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('HomeRail', () => {
  it('行き先のボタンは選んでいる物だけ aria-current=page、押すと親へ渡す。下に使い方・設定', () => {
    const onView = vi.fn(), onAction = vi.fn();
    render(<HomeRail view="projects" onView={onView} onAction={onAction} />);
    const nav = screen.getByRole('navigation', { name: 'ホームの行き先' });
    expect([...nav.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual(['案件', 'スライド', 'サムネ', '素材置場', '作業', '使い方', '設定']);
    expect(screen.getByRole('button', { name: '案件' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'スライド' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '素材置場' }));
    expect(onView).toHaveBeenCalledWith('library');
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    expect(onAction).toHaveBeenCalledWith('settings');
    fireEvent.click(screen.getByRole('button', { name: '使い方' }));
    expect(onAction).toHaveBeenCalledWith('help');
  });
  it('アイコンだけのボタンはどれも右に出るツールチップを持ち、設定はキーの札を添える', () => {
    render(<HomeRail view="slides" onView={vi.fn()} onAction={vi.fn()} />);
    for (const button of screen.getByRole('navigation').querySelectorAll('button')) {
      expect(button.getAttribute('data-tooltip')).toBe(button.getAttribute('aria-label'));
      expect(button.getAttribute('data-tooltip-side')).toBe('right');
    }
    expect(screen.getByRole('button', { name: '設定' }).getAttribute('data-shortcut')).toBe('⌘ ,');
  });
  it('↓ で次のボタンへ焦点が移る', () => {
    render(<HomeRail view="projects" onView={vi.fn()} onAction={vi.fn()} />);
    const first = screen.getByRole('button', { name: '案件' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'スライド' }));
  });
  it('作業のベルは、終わった作業を見ていない間だけ 7px の点を付ける（読み上げにも伝える）', () => {
    const { rerender } = render(<HomeRail view="projects" onView={vi.fn()} onAction={vi.fn()} workDot />);
    const work = screen.getByRole('button', { name: '作業' });
    expect(work.querySelector('.home-rail-dot')).not.toBeNull();
    expect(work.getAttribute('aria-description')).toBe('終わった作業があります');
    rerender(<HomeRail view="work" onView={vi.fn()} onAction={vi.fn()} />);
    expect(screen.getByRole('button', { name: '作業' }).querySelector('.home-rail-dot')).toBeNull();
  });
});
