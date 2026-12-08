/** @vitest-environment jsdom */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AI_TOOL_NAMES, AiMark } from './AiMark';

afterEach(cleanup);

const TOOLS = ['claude', 'codex', 'antigravity'] as const;

it('3 つの AI は同じ形の丸（circle 1 つ）で、色は data-tool ごとの CSS の変数。ロゴのパス・グラデーション・文字は描かない', () => {
  for (const tool of TOOLS) {
    const view = render(<AiMark tool={tool} />);
    const mark = view.container.querySelector('.ai-mark')!;
    expect(mark.getAttribute('data-tool')).toBe(tool);
    expect(mark.querySelectorAll('circle').length, tool).toBe(1);
    expect(mark.querySelector('circle')!.getAttribute('fill')).toBe('currentColor');
    expect(mark.querySelector('path, linearGradient, text, image'), tool).toBeNull();
    view.unmount();
  }
});

it('丸は 8px（16px 以上の箱では 10px）。箱は頼んだ大きさで、丸より小さくはしない', () => {
  for (const [size, box, diameter] of [[8, 8, 8], [12, 12, 8], [14, 14, 8], [16, 16, 10], [22, 22, 10], [4, 8, 8]] as const) {
    const view = render(<AiMark tool="codex" size={size} />);
    const mark = view.container.querySelector('.ai-mark')!;
    expect(mark.getAttribute('width'), `${size}`).toBe(String(box));
    expect(mark.getAttribute('height'), `${size}`).toBe(String(box));
    const circle = mark.querySelector('circle')!;
    expect(Number(circle.getAttribute('r')) * 2, `${size}`).toBe(diameter);
    expect(Number(circle.getAttribute('cx')), `${size}`).toBe(box / 2);
    view.unmount();
  }
});

it('既定は飾り（aria-hidden）。label で読み上げ名とツールチップ、label={true} は各社名', () => {
  const plain = render(<AiMark tool="claude" />);
  const mark = plain.container.querySelector('.ai-mark')!;
  expect(mark.getAttribute('aria-hidden')).toBe('true');
  expect(mark.getAttribute('data-tooltip')).toBeNull();
  plain.unmount();
  const named = render(<AiMark tool="antigravity" label />);
  const img = named.getByRole('img', { name: 'Antigravity' });
  expect(img.getAttribute('data-tooltip')).toBe('Antigravity');
  expect(img.getAttribute('aria-hidden')).toBeNull();
  named.unmount();
  const custom = render(<AiMark tool="codex" label="AI" />);
  expect(custom.getByRole('img', { name: 'AI' }).getAttribute('data-tooltip')).toBe('AI');
});

it('各社名は今の表示名', () => {
  expect(AI_TOOL_NAMES).toEqual({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' });
});

// ---- 丸の色: ダーク（:root）とライト（:root[data-theme=light]）のそれぞれで、地とのコントラスト 3:1 以上 ----

const css = readFileSync(resolve(__dirname, 'native-mg.css'), 'utf8');

/** --ai-dot- を持つ規則の中身（selector の直後の { から } まで）。同じ selector の別の規則は飛ばす。 */
function block(selector: string): string {
  for (let start = css.indexOf(`${selector} {`); start >= 0; start = css.indexOf(`${selector} {`, start + 1)) {
    const body = css.slice(start, css.indexOf('}', start));
    if (body.includes('--ai-dot-')) return body;
  }
  throw new Error(`${selector} に --ai-dot- の規則が無い`);
}

/** 規則の中の --ai-dot-<tool> を色まで解く（var(--x) は :root の値から引く）。 */
function tokens(selector: string): Record<string, string> {
  const root = block(':root');
  const body = block(selector);
  const resolve1 = (text: string, name: string): string => {
    const match = new RegExp(`${name}:\\s*([^;]+);`).exec(text);
    expect(match, `${selector} ${name}`).not.toBeNull();
    const value = match![1]!.trim();
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    return ref ? resolve1(root, ref[1]!) : value;
  };
  return Object.fromEntries(TOOLS.map(tool => {
    const color = resolve1(body, `--ai-dot-${tool}`);
    expect(color, `${selector} ${tool}`).toMatch(/^#[0-9a-f]{6}$/i);
    return [tool, color];
  }));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** 丸が乗りうる地（native-mg.css・styles.css の --bg-0〜4 と選択の面 --sel-bg。いちばん明るい／暗い物を含む）。 */
const DARK_GROUNDS = ['#000000', '#141414', '#1e1e1e', '#2c2c2c', '#414141', '#020202', '#202020', '#2b2b2b', '#3a3a3a', '#3d3d3d', '#101312', '#1a1e1c', '#232927', '#2d3431', '#384039'];
const LIGHT_GROUNDS = ['#ffffff', '#f5f5f5', '#ebebeb', '#dddddd', '#c6c6c6', '#ededed', '#e5e5e5', '#e8e8e8', '#dfe0e1', '#e5e5e6', '#d6d7d8', '#d0d1d2', '#f2f4f3', '#edf0ee', '#e3e8e5', '#d8dfdb'];

/** 縦タブの「AI に頼む」（native-restoration.css）。待機中も作業中も、明暗どちらのテーマでも暗い鋼（縁 #0a0a0a・板の地 #1a1a1a）。 */
const RAIL_AI = '.native-activity-ai .ai-mark';
const STEEL_GROUNDS = ['#0a0a0a', '#1a1a1a', ...DARK_GROUNDS];

it('丸の色はダーク・ライト・縦タブの「AI に頼む」（暗い鋼）それぞれで、どの地とも 3:1 以上。3 色は別の色', () => {
  for (const [selector, grounds] of [[':root', DARK_GROUNDS], [':root[data-theme=light]', LIGHT_GROUNDS], [RAIL_AI, STEEL_GROUNDS]] as const) {
    const colors = tokens(selector);
    expect(new Set(Object.values(colors).map(c => c.toLowerCase())).size, selector).toBe(3);
    for (const tool of TOOLS) {
      for (const ground of grounds) expect(contrast(colors[tool]!, ground), `${selector} ${tool} on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  }
  for (const tool of TOOLS) expect(css, tool).toContain(`.ai-mark[data-tool=${tool}] { color: var(--ai-dot-${tool}); }`);
  // 縦タブの「AI に頼む」の板が暗い鋼のままであること（明るくなったら上の地の一覧を見直す）。
  const restoration = readFileSync(resolve(__dirname, 'native-restoration.css'), 'utf8');
  expect(restoration).toMatch(/\.native-activity-item\.native-activity-ai \{[^}]*background-color:#0a0a0a/);
  expect(restoration).toMatch(/\.native-activity-ai::before \{[^}]*background:var\(--steel-brushed,#1a1a1a\)/);
});

it('作業中の明滅のいちばん薄い時も、丸は暗い鋼の板（磨いた模様の明るい所 #343637 を含む）の上で 3:1 以上', () => {
  const restoration = readFileSync(resolve(__dirname, 'native-restoration.css'), 'utf8');
  const dimmest = Number(/@keyframes native-ai-dot-blink \{[^}]*opacity:([\d.]+)/.exec(restoration)?.[1]);
  expect(dimmest).toBeGreaterThan(0);
  const blend = (fg: string, bg: string, alpha: number) => '#' + [1, 3, 5].map(i => {
    const f = parseInt(fg.slice(i, i + 2), 16), b = parseInt(bg.slice(i, i + 2), 16);
    return Math.round(b + (f - b) * alpha).toString(16).padStart(2, '0');
  }).join('');
  const colors = tokens(RAIL_AI);
  for (const tool of TOOLS) {
    for (const ground of ['#0a0a0a', '#1a1a1a', '#343637']) {
      expect(contrast(blend(colors[tool]!, ground, dimmest), ground), `${tool} on ${ground} at ${dimmest}`).toBeGreaterThanOrEqual(3);
    }
  }
  // forced-colors ではホバー・開いている間も金属の絵を出さない（ButtonFace の地のまま）。
  expect(restoration).toMatch(/@media \(forced-colors: active\) \{[\s\S]*native-activity-ai:is\(:hover:not\(:disabled\),\[aria-expanded=true\]\) \{background:ButtonFace/);
});

// ---- 配布物に各社のロゴが残っていない（権利の課題への対応） ----

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(tsx?|css|html|svg|mjs|js)$/.test(name) ? [path] : [];
  });
}

it('src にロゴの SVG パス（Claude・OpenAI・Antigravity の弧）と Google の 4 色のグラデーションが無い', () => {
  // 探す文字列はこのファイル自身に当たらないよう、分けて書いて実行時につなぐ。
  const needles = [
    ['M4.709 15.955', 'l4.72-2.647'], // Claude
    ['M9.205 8.658', 'v-2.26c0-.19'], // OpenAI
    ['M3.5 20.5C6.5 20 ', '8.2 3.5 12 3.5'], // Antigravity の弧
    ['provider-', 'icons'],
  ].map(parts => parts.join(''));
  const self = resolve(__filename);
  const hits: string[] = [];
  const root = resolve(__dirname, '../..');
  for (const file of sourceFiles(root)) {
    if (resolve(file) === self) continue;
    const text = readFileSync(file, 'utf8');
    for (const needle of needles) if (text.includes(needle)) hits.push(`${file}: ${needle}`);
    // Google の 4 色（赤・黄・緑・青）を 1 つのファイルで全部使うグラデーション。
    if (['#ea4335', '#fbbc04', '#34a853', '#4285f4'].every(color => text.toLowerCase().includes(color))) hits.push(`${file}: google gradient`);
  }
  expect(hits).toEqual([]);
});
