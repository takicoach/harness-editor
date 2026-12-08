import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCOPE = '[data-panel-layout=track] .native-timeline[data-timeline-chrome]';
const LIGHT = `:root[data-theme="light"] ${SCOPE}`;
const css = readFileSync(resolve(__dirname, 'native-track-timeline.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** 簡易パーサー。入れ子（@media など）は読めないので、出会ったら黙って捨てず試験を落とす。 */
const parseRules = (source: string) => source.split('}').filter(part => part.trim() !== '').map(part => {
  const pair = part.split('{');
  if (pair.length !== 2) throw new Error(`入れ子または読めない規則: ${part.trim().slice(0, 80)}`);
  return { selectors: pair[0]!.split(',').map(item => item.trim()), body: pair[1]! };
});
const rules = parseRules(css);
it('タイムラインの知らせは後ろの定規を不透明な淡い面で覆う', () => {
  const rule = rules.find(item => item.selectors.includes(`${SCOPE} .native-ptl-notice:not(:empty)`));
  expect(rule?.body).toMatch(/background:\s*color-mix\(in srgb,\s*var\(--accent\) 9%,\s*var\(--bg-1\)\)/);
});
const vars = (selector: string): Record<string, string> => {
  const rule = rules.find(item => item.selectors.includes(selector));
  if (!rule) throw new Error(`${selector} の規則が無い`);
  return Object.fromEntries([...rule.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map(match => [match[1]!, match[2]!.trim()]));
};
/** 計画書 D9 の表: 地・縁・選択中・文字・波形の RGB。 */
const PALETTE: Record<string, Record<'dark' | 'light', [string, string, string, string, string]>> = {
  video: { dark: ['#004b67', '#195d76', '#005576', '#d9d9d9', '95,194,254'], light: ['#7fc4dd', '#5fa9c4', '#5fb0cf', '#10303c', '11,92,125'] },
  telop: { dark: ['#751187', '#832993', '#811395', '#d9d9d9', '218,115,237'], light: ['#d9a6e3', '#b77cc4', '#c887d5', '#35103c', '104,12,121'] },
  title: { dark: ['#3e0aae', '#5122b6', '#430bbd', '#d9d9d9', '154,115,237'], light: ['#b5a2ee', '#8c76d6', '#987ee4', '#1b103c', '46,12,121'] },
  bgm: { dark: ['#2a5507', '#3f6620', '#316308', '#d9d9d9', '159,215,124'], light: ['#b4dc97', '#86b765', '#9ccd78', '#233c10', '47,107,18'] },
  se: { dark: ['#893a04', '#954e1d', '#984004', '#d9d9d9', '240,185,135'], light: ['#f0bf93', '#cf9560', '#e7a76e', '#3c2510', '138,61,6'] },
  jimaku: { dark: ['#072b7d', '#20408a', '#08308c', '#d9d9d9', '115,152,237'], light: ['#98b0e6', '#6d89ca', '#7795da', '#101d3c', '12,45,121'] },
  image: { dark: ['#7d6207', '#8a7220', '#8c6d08', '#d9d9d9', '237,208,115'], light: ['#e6d498', '#cab46d', '#dac377', '#3c3210', '121,95,12'] },
  vi: { dark: ['#077d60', '#208a70', '#088c6b', '#d9d9d9', '115,237,206'], light: ['#98e6d3', '#6dcab3', '#77dac1', '#103c31', '12,121,93'] },
  shape: { dark: ['#7d0738', '#8a204c', '#8c083f', '#d9d9d9', '237,115,166'], light: ['#e698b9', '#ca6d94', '#da77a0', '#3c1023', '121,12,57'] },
};

describe('Track 系のタイムラインの CSS', () => {
  it('簡易パーサーは入れ子に出会うと落ちる（黙って捨てない）', () => {
    expect(() => parseRules('@media (min-width:1px){ .a{color:red} }')).toThrow('入れ子');
    expect(parseRules('.a,.b{color:red}')).toEqual([{ selectors: ['.a', '.b'], body: 'color:red' }]);
  });
  it('規則は全部 Track 系のタイムラインの範囲の下にある（仕上げタブと Harness の配置に漏れない）', () => {
    expect(rules.length).toBeGreaterThan(20);
    for (const rule of rules) for (const selector of rule.selectors) expect(selector.startsWith(SCOPE) || selector.startsWith(LIGHT), selector).toBe(true);
  });
  it('選択中のクリップの outline:none は、キーボードのフォーカス枠を消さない（フォーカス時は枠を取り戻す）', () => {
    const sel = `${SCOPE} .native-track>.native-clip.is-selected:not(.native-clip-trial)`;
    expect(rules.find(item => item.selectors.includes(sel))!.body).toContain('outline:none');
    const focus = rules.find(item => item.selectors.includes(`${sel}:focus-visible`));
    expect(focus, 'フォーカス時の規則が無い').toBeTruthy();
    expect(focus!.body).toMatch(/outline:\s*2px solid var\(--ptl-accent\)/);
    expect(focus!.body).not.toContain('outline:none');
  });
  it('色の変数はダークが設計 §4 の実測値、ライトが初期案', () => {
    expect(vars(SCOPE)).toMatchObject({ '--ptl-bg': '#1d1d1d', '--ptl-sep': '#303030', '--ptl-on': '#4b4b4b', '--ptl-fg': '#b0b0b0', '--ptl-tick': '#8d8d8d', '--ptl-accent': '#4096f3', '--ptl-sel': '#ebebeb', '--ptl-work': '#f0f000', '--ptl-mute': '#67dea8', '--ptl-mute-fg': '#0e0e0e', '--ptl-solo': '#e9c700', '--ptl-solo-fg': '#0e0e0e' });
    expect(vars(LIGHT)).toMatchObject({ '--ptl-bg': '#f2f2f2', '--ptl-sep': '#d0d0d0', '--ptl-on': '#b8b8b8', '--ptl-fg': '#4a4a4a', '--ptl-tick': '#808080', '--ptl-accent': '#1473e6', '--ptl-sel': '#1a1a1a', '--ptl-work': '#c9a800', '--ptl-mute': '#2fb37c', '--ptl-mute-fg': '#ffffff', '--ptl-solo': '#d4a900', '--ptl-solo-fg': '#0e0e0e' });
  });
  it.each(Object.keys(PALETTE))('役割 %s のクリップと波形の色（ダーク・ライト）。--track-* も同じ地に読み替える', key => {
    for (const scheme of ['dark', 'light'] as const) {
      const [fill, edge, sel, fg, wave] = PALETTE[key]![scheme], scope = scheme === 'dark' ? SCOPE : LIGHT;
      expect(vars(`${scope} .native-track[data-accent=${key}]`)).toEqual({ '--ptl-c-fill': fill, '--ptl-c-edge': edge, '--ptl-c-sel': sel, '--ptl-c-fg': fg, '--wave-rms': `rgba(${wave},.9)`, '--wave-peak': `rgba(${wave},.45)` });
      expect(vars(scope)[`--track-${key}`]).toBe(fill);
    }
  });
  it('S（ソロ）は音声の見出しだけ 5 列目、押した時の地は --ptl-solo（設計 §3・§4。文字色と列は未決 U3 の仮の値）', () => {
    const body = (selector: string) => { const rule = rules.find(item => item.selectors.includes(`${SCOPE} ${selector}`)); if (!rule) throw new Error(`${selector} の規則が無い`); return rule.body; };
    /** 宣言を 1 つの単位として照合する（`grid-column:5` が `grid-column:5/-1` に当たらない）。 */
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    expect(declares(body('.native-ptl-header.native-ptl-audio'), 'grid-template-columns:24px 24px 6px minmax(0,1fr) 6px auto 6px 24px 6px 24px')).toBe(true);
    expect(declares(body('.native-ptl-toggle[data-kind=solo]'), 'grid-column:10')).toBe(true);
    const on = body('.native-ptl-toggle[data-kind=solo][aria-pressed=true]');
    expect([declares(on, 'background:var(--ptl-solo)'), declares(on, 'color:var(--ptl-solo-fg)')]).toEqual([true, true]);
  });
  it('M・S・目はマウスを載せた時と押している間に見た目が変わる。色は --ptl-* の変数だけ（ライト・ダークとも）。押した状態の地を上書きしない', () => {
    const find = (selector: string) => { const i = rules.findIndex(item => item.selectors.includes(`${SCOPE} ${selector}`)); if (i < 0) throw new Error(`${selector} の規則が無い`); return { i, body: rules[i]!.body }; };
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    const hover = find('.native-ptl-toggle:hover:not(:disabled)'), active = find('.native-ptl-toggle:active:not(:disabled)');
    expect(declares(hover.body, 'background:var(--ptl-on)')).toBe(true);
    expect(declares(active.body, 'background:var(--ptl-sep)')).toBe(true);
    for (const body of [hover.body, active.body]) expect(body).not.toMatch(/#[0-9a-f]{3,8}\b|rgb/i);
    // 押した状態（M・S の ON）の地と文字より前に書く（後ろに書くと ON の色を消す）
    const mute = find('.native-ptl-toggle[data-kind=mute][aria-pressed=true]'), solo = find('.native-ptl-toggle[data-kind=solo][aria-pressed=true]');
    expect(Math.max(hover.i, active.i)).toBeLessThan(Math.min(mute.i, solo.i));
    // ON の段は地を変えず明るさで反応する
    for (const state of ['hover', 'active']) for (const kind of ['mute', 'solo']) {
      const rule = find(`.native-ptl-toggle[data-kind=${kind}][aria-pressed=true]:${state}:not(:disabled)`);
      expect(rule.body).toMatch(/filter:brightness\(/);
    }
  });
  it('音量の線: 帯は高さ 8（線の上下 3＋線 2）・端のつまみ（native.css で z-index 2）より下・表示だけ（押し通す）。線は帯の真ん中に太さ 2、色は段の名前の色（設計 §13-10・計画の「実測」。色は未決 U1 の仮の値）', () => {
    const body = (selector: string) => { const rule = rules.find(item => item.selectors.includes(`${SCOPE} ${selector}`)); if (!rule) throw new Error(`${selector} の規則が無い`); return rule.body; };
    /** 宣言を 1 つの単位として照合する（`height:8px` が `line-height:8px` に当たらない）。 */
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    const band = body('.native-ptl-volume'), line = body('.native-ptl-volume>i');
    expect(['position:absolute', 'left:0', 'right:0', 'height:8px', 'z-index:1', 'pointer-events:none'].map(item => declares(band, item))).toEqual([true, true, true, true, true, true]);
    expect(['position:absolute', 'top:3px', 'height:2px', 'background:var(--ptl-c-fg)'].map(item => declares(line, item))).toEqual([true, true, true, true]);
    // 端のつまみ（z-index 2）が帯（1）より上にある＝重なる所はつまみが勝つ（未決 U3）
    expect(Number(/^\.native-trim \{[^}]*z-index:(\d+)/m.exec(readFileSync(resolve(__dirname, 'native.css'), 'utf8'))?.[1])).toBe(2);
  });
  it('音量の線の帯は、つかめる時（選択工具）だけ押せて、上下の矢印のポインターになる（未決 U1・U3 の仮の値）', () => {
    const rule = rules.find(item => item.selectors.includes(`${SCOPE} .native-ptl-volume[data-volume-grab]`));
    if (!rule) throw new Error('.native-ptl-volume[data-volume-grab] の規則が無い');
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    expect([declares(rule.body, 'pointer-events:auto'), declares(rule.body, 'cursor:ns-resize')]).toEqual([true, true]);
  });
  it('番号の箱（第 3 段 a）: 切は地なし・文字 --ptl-fg、載せると --ptl-on、入は --ptl-target／--ptl-target-fg（未決 U3）。帯の塗りは行へ移す（未決 U14）', () => {
    const find = (selector: string) => { const i = rules.findIndex(item => item.selectors.includes(`${SCOPE} ${selector}`)); if (i < 0) throw new Error(`${selector} の規則が無い`); return { i, body: rules[i]!.body }; };
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    const box = find('.native-ptl-target').body, hover = find('.native-ptl-target:hover'), on = find('.native-ptl-target[aria-pressed=true]');
    expect(['grid-column:2', 'align-self:stretch', 'padding:0', 'border:0', 'border-right:1px solid var(--ptl-sep)', 'background:transparent', 'color:var(--ptl-fg)'].filter(item => !declares(box, item))).toEqual([]);
    expect([declares(hover.body, 'background:var(--ptl-on)'), declares(on.body, 'background:var(--ptl-target)'), declares(on.body, 'color:var(--ptl-target-fg)'), hover.i < on.i]).toEqual([true, true, true, true]);
    expect([vars(SCOPE)['--ptl-target'], vars(SCOPE)['--ptl-target-fg'], vars(LIGHT)['--ptl-target'], vars(LIGHT)['--ptl-target-fg']]).toEqual(['#005cc8', '#ebebeb', '#1473e6', '#ffffff']);
    expect(declares(find('.native-inout[data-native-inout-rows]').body, 'background:transparent')).toBe(true);
    expect(['position:absolute', 'left:0', 'right:0', 'background:color-mix(in srgb,var(--warn-fg) 10%,transparent)'].filter(item => !declares(find('.native-inout-row').body, item))).toEqual([]);
  });
  it('鍵とロック（第 3 段 b）: 列は鍵 24・番号 24 が隙間なし、ほかは 6。鍵の入は地 --ptl-on・絵 --ptl-lock-on。暗くした見出しと斜線（設計 §2・§4(b)(c)・U4）', () => {
    const find = (selector: string) => { const rule = rules.find(item => item.selectors.includes(`${SCOPE} ${selector}`)); if (!rule) throw new Error(`${selector} の規則が無い`); return rule.body; };
    const declares = (text: string, declaration: string) => text.split(';').map(part => part.trim()).includes(declaration);
    const missing = (selector: string, list: string[]) => list.filter(item => !declares(find(selector), item));
    expect(missing('.native-ptl-header', ['grid-template-columns:24px 24px 6px minmax(0,1fr) 6px auto 6px 24px', 'gap:0'])).toEqual([]);
    expect([missing('.native-ptl-name', ['grid-column:4']), missing('.native-ptl-header .native-track-tools', ['grid-column:6']), missing('.native-ptl-toggle', ['grid-column:8'])]).toEqual([[], [], []]);
    expect(missing('.native-ptl-lock', ['grid-column:1', 'align-self:center', 'width:24px', 'height:24px', 'min-height:0', 'padding:0', 'border:0', 'background:transparent', 'color:var(--ptl-fg)'])).toEqual([]);
    expect(missing('.native-ptl-lock[aria-pressed=true]', ['background:var(--ptl-on)', 'color:var(--ptl-lock-on)'])).toEqual([]);
    expect([missing('.native-ptl-header[data-locked] .native-ptl-target[aria-pressed=true]', ['color:var(--ptl-lock-target-fg)']), missing('.native-ptl-header[data-locked] .native-ptl-name', ['color:var(--ptl-lock-dim)'])]).toEqual([[], []]);
    expect([missing('.native-ptl-header[data-locked] .native-ptl-toggle', ['opacity:.5']), declares(find('.native-ptl-header[data-locked] .native-ptl-toggle'), 'color:var(--ptl-lock-dim)'), missing('.native-ptl-lock:hover', ['background:var(--ptl-on)', 'color:var(--ptl-sel)'])]).toEqual([[], false, []]);
    expect(missing('.native-ptl-lock-stripes', ['position:absolute', 'top:0', 'bottom:0', 'right:0', 'pointer-events:none', 'background-image:var(--ptl-lock-stripes)'])).toEqual([]);
    expect(['--ptl-lock-on', '--ptl-lock-target-fg', '--ptl-lock-dim'].map(key => [vars(SCOPE)[key], vars(LIGHT)[key]])).toEqual([['#d0d0d0', '#2a2a2a'], ['#4687d3', '#7fa9e0'], ['#6e6e6e', '#a0a0a0']]);
    expect([vars(SCOPE)['--ptl-lock-stripes']?.includes('%234a4a4a'), vars(LIGHT)['--ptl-lock-stripes']?.includes('%23b8b8b8')]).toEqual([true, true]);
  });
  it('ロック中の段のクリップの上は通常の矢印（第 3 段 c・U25）', () => {
    const rule = rules.find(item => item.selectors.includes(`${SCOPE} .native-track[data-locked]>.native-clip`));
    expect(rule?.body.split(';').map(part => part.trim())).toContain('cursor:default');
  });
});

it('MG の強調はアプリアイコンの主バーの金（グラデーションの中央の色）を使う', () => {
  const logo = readFileSync(resolve(__dirname, '../../../public/favicon.svg'), 'utf8');
  const gradientId = logo.match(/<rect x="12" y="16"[^>]* fill="url\(#([\w-]+)\)"/)?.[1];
  expect(gradientId).toBeDefined();
  const stops = logo.match(new RegExp(`<linearGradient id="${gradientId}"[^>]*>(.*?)</linearGradient>`, 's'))?.[1] ?? '';
  const bar = stops.match(/<stop offset="\.5" stop-color="(#[0-9a-f]{6})"/)?.[1];
  expect(bar).toBeDefined();
  const mg = readFileSync(resolve(__dirname, 'native-mg.css'), 'utf8');
  expect(mg.match(/--mg-accent:\s*(#[0-9a-f]{6});/)?.[1]).toBe(bar);
});

it('MG の面色はダークとライトの共通テーマとして宣言される', () => {
  const mg = readFileSync(resolve(__dirname, 'native-mg.css'), 'utf8');
  expect(mg).toMatch(/:root\s*\{[^{}]*--bg-0:\s*#000;/);
  expect(mg).toMatch(/:root\[data-theme=light\]\s*\{[^{}]*--bg-0:\s*#fff;/);
  // 古い緑の AI の帯の色と時間（2026-11-29 に帯ごと撤去）は残さない。
  expect(mg).not.toMatch(/--mg-ai-(?:fill|hover|active)|--dur-ai-cycle/);
  expect(readFileSync(resolve(__dirname, '../styles.css'), 'utf8')).not.toContain('--dur-ai-cycle');
});
