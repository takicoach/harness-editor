/** @vitest-environment jsdom */
// src/app/Icon.test.tsx
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Icon, ICON_NAMES, type IconName } from './Icon';

afterEach(cleanup);

const SHAPES = 'path,circle,rect,line,polyline,polygon,ellipse';

/** 束 F0（Orca の型を取り入れる）で足した名前。呼ぶ側はこの名前で lucide の印を使う。 */
const F0_NAMES: IconName[] = ['home', 'slides', 'image', 'archive', 'bell', 'settings', 'help', 'search', 'command', 'keyboard', 'book',
  'external', 'refresh', 'download', 'disk', 'coffee', 'sparkles', 'trash', 'remove', 'more', 'chevron-right', 'chevron-left', 'chevron-down',
  'sun', 'moon', 'monitor', 'plus', 'x', 'check', 'loader', 'undo', 'branch', 'compare', 'captions', 'script', 'adjust', 'todo', 'history',
  'play', 'music', 'film', 'panel-left', 'panel-right', 'send'];

/** lucide に置き換える前からある名前（呼ぶ側を変えないので全部残す）。 */
const LEGACY_NAMES: IconName[] = ['range-start', 'range-end', 'go-range-start', 'go-range-end', 'remove-gap', 'remove-close', 'folder',
  'chevron-down', 'chevron-left', 'chevron-right', 'undo', 'redo', 'save', 'panel-left-close', 'panel-left-open', 'search', 'plus', 'portrait',
  'landscape', 'square', 'ellipse', 'message', 'trash', 'sun', 'moon', 'gear', 'home', 'music', 'transcript', 'captions', 'script', 'play',
  'pause', 'skip-back', 'skip-forward', 'step-back', 'step-forward', 'rewind', 'fast-forward', 'eye', 'eye-off', 'scissors', 'cursor', 'magnet',
  'pen', 'check', 'x', 'volume', 'mute', 'roll-tool', 'slide-tool', 'hand-tool', 'rate-tool', 'slip-tool', 'title-tool', 'rect-mask-tool',
  'ellipse-mask-tool', 'sparkles', 'panel-left', 'panel-right', 'layout-wide', 'type', 'image', 'shapes', 'film', 'sliders', 'question',
  'arrow-up', 'arrow-down', 'export', 'grip', 'layout-tall', 'refresh', 'maximize', 'minimize', 'rows', 'ripple', 'link', 'fade-handle', 'more'];

it('既存の名前と F0 の名前がすべて使える', () => {
  const names = new Set<string>(ICON_NAMES);
  expect([...LEGACY_NAMES, ...F0_NAMES].filter(name => !names.has(name))).toEqual([]);
});

it('どの名前も形を 1 つ以上持つ svg を描く', () => {
  for (const name of ICON_NAMES) {
    const view = render(<Icon name={name} />);
    const svg = view.container.querySelector('svg');
    expect(svg, name).not.toBeNull();
    expect(svg!.querySelectorAll(SHAPES).length, name).toBeGreaterThan(0);
    view.unmount();
  }
});

it('filled は塗りつぶし（再生・一時停止の三角と二本線に使う）', () => {
  const view = render(<Icon name="play" filled />);
  const svg = view.container.querySelector('svg')!;
  expect(svg.getAttribute('fill')).toBe('currentColor');
  expect(svg.getAttribute('stroke')).toBe('none');
});

it('既定は線画（stroke 1.6・fill none）で、大きさと線は CSS 変数に任せる', () => {
  const view = render(<Icon name="eye" />);
  const svg = view.container.querySelector('svg')!;
  expect(svg.getAttribute('fill')).toBe('none');
  expect(svg.getAttribute('stroke-width')).toBe('1.6');
  expect(svg.getAttribute('width')).toBe('14');
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.classList.contains('ui-icon')).toBe(true);
  expect(svg.style.getPropertyValue('--icon-size')).toBe('');
  expect(svg.style.getPropertyValue('--icon-stroke')).toBe('');
});

it('size と strokeWidth を渡すと、その要素の --icon-size・--icon-stroke を上書きする', () => {
  const view = render(<Icon name="more" size={18} strokeWidth={3} />);
  const svg = view.container.querySelector('svg')!;
  expect(svg.getAttribute('width')).toBe('18');
  expect(svg.getAttribute('stroke-width')).toBe('3');
  expect(svg.style.getPropertyValue('--icon-size')).toBe('18px');
  expect(svg.style.getPropertyValue('--icon-stroke')).toBe('3');
});

it('lucide に無い編集用の印（工具・範囲）は手描きの線のまま', () => {
  const view = render(<Icon name="roll-tool" />);
  expect(view.container.querySelector('path')!.getAttribute('d')).toBe('M12 4v16M3 12h6m-3-3-3 3 3 3m9-3h6m-3-3 3 3-3 3');
});

it('loader は回る印のクラスを持つ（止めるのは CSS の reduced-motion）', () => {
  const view = render(<Icon name="loader" />);
  expect(view.container.querySelector('svg')!.classList.contains('ui-icon-spin')).toBe(true);
});

it('鋼の節に F0 のトークンがあり、印の既定の規則が CSS 変数を読む', () => {
  const css = readFileSync(resolve('src/app/native/native-mg.css'), 'utf8');
  for (const token of ['--icon-size:14px', '--icon-size-rail:16px', '--icon-size-dense:12px', '--icon-stroke:1.6', '--menu-radius:6px',
    '--menu-row:26px', '--rail-w:40px', '--sb-h:24px', '--usage-bar:48px', '--asset-row:40px', '--project-row:40px'])
    expect(css.replace(/\s+/g, ''), token).toContain(`${token};`);
  const rule = css.match(/:where\(svg\.ui-icon\)\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/width:\s*var\(--icon-size/);
  expect(rule).toMatch(/stroke-width:\s*var\(--icon-stroke/);
  expect(css).toMatch(/prefers-reduced-motion[^{]*\{[^}]*\.ui-icon-spin/);
});
