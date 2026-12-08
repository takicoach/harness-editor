// src/app/native/nativeAudioMeterCss.test.ts
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCOPE = '[data-panel-layout=track]';
const css = readFileSync(resolve(__dirname, 'native-audio-meter.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = css.split('}').map(part => part.split('{')).filter(pair => pair.length === 2)
  .map(([selector, body]) => ({ selectors: selector!.split(',').map(item => item.trim()), body: body!.trim() }));
const body = (selector: string): string => {
  const rule = rules.find(item => item.selectors.includes(selector));
  if (!rule) throw new Error(`${selector} の規則が無い`);
  return rule.body;
};

/** 宣言を 1 つの単位として照合する（`grid-column:1` が `grid-column:1/-1` に、`height:8px` が `min-height:8px` に当たらない）。 */
const declares = (text: string, declaration: string): boolean => text.split(';').map(part => part.trim()).includes(declaration);
describe('音声メーターの CSS（設計 §3・§4・§13-3）', () => {
  it('入れ子と @ 規則を使わない（簡易の読み取りで取りこぼさない）。規則は全部追加の編集配置の下にある', () => {
    expect(css).not.toMatch(/\{[^}]*\{/);
    expect(css).not.toContain('@');
    expect(rules.length).toBeGreaterThanOrEqual(10);
    for (const rule of rules) for (const selector of rule.selectors) expect(selector.startsWith(`${SCOPE} `), selector).toBe(true);
  });
  it('メーターを出す時だけ、タイムラインの右に独立した列を足す', () => {
    const layout = readFileSync(resolve(__dirname, 'native-edit-style.css'), 'utf8');
    expect(layout).toMatch(/\[data-panel-layout=track\] \.native-edit-sequence\[data-audio-meter\]\s*\{[^}]*grid-template-columns:minmax\(0,1fr\) auto;[^}]*column-gap:var\(--native-edit-divider\)/);
  });
  it('枠 110・左から棒 2 本（各 29・間 1）・数字の列・黒地。ダークとライトで同じ（テーマ別の規則を持たない）', () => {
    const meter = body(`${SCOPE} .native-audio-meter`);
    for (const part of ['width:110px', 'grid-template-columns:29px 29px minmax(0,1fr)', 'grid-template-rows:8px minmax(0,1fr)', 'column-gap:1px', 'background:#000']) expect(declares(meter, part), part).toBe(true);
    expect(css).not.toContain('data-theme');
  });
  it('宣言の照合は完全一致（別の宣言の一部には当たらない）', () => {
    expect(declares('display:grid;grid-column:1/-1;grid-row:1', 'grid-column:1')).toBe(false);
    expect(declares('min-height:8px', 'height:8px')).toBe(false);
    expect(declares('display:grid;grid-column:1;grid-row:1', 'grid-column:1')).toBe(true);
  });
  it('仮の値（未決 U2・U5）: 数字は棒の右（3 列目）に左寄せ、振り切れの印は高さ 8', () => {
    expect(declares(body(`${SCOPE} .native-audio-meter-scale`), 'grid-column:3')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter-scale>span`), 'left:4px')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter-bar[data-channel=left]`), 'grid-column:1')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter-bar[data-channel=right]`), 'grid-column:2')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter>.native-audio-meter-clip`), 'height:8px')).toBe(true);
  });
  it('棒は上から #f54c46 → #f4f045 → #52eb45 → #378f45、覆いは黒、最大値の線 #ffff00、振り切れ #f54646', () => {
    expect(body(`${SCOPE} .native-audio-meter-bar`)).toMatch(/linear-gradient\(to bottom,#f54c46[^,]*,#f4f045[^,]*,#52eb45[^,]*,#378f45/);
    expect(declares(body(`${SCOPE} .native-audio-meter-cover`), 'background:#000')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter-peak`), 'background:#ffff00')).toBe(true);
    expect(declares(body(`${SCOPE} .native-audio-meter>.native-audio-meter-clip[data-clipped=true]`), 'background:#f54646')).toBe(true);
  });
});
