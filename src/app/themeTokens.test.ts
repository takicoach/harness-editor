/**
 * R-6 / R-7 の回帰固定: ライトテーマの影トークンと波形色トークンが
 * :root（ダーク既定）と [data-theme="light"] とで実際に別値へ出し分けられていることを
 * styles.css のテキストから直接検証する（ビルド後の computed style ではなく
 * ソース上のトークン定義そのものを固定する低コストな回帰）。
 *
 * R-6: ライトテーマの box-shadow がダークの黒系ハードコード
 *      （rgba(0, 0, 0, α)）のままだと、白い面で影が濁って浮く。
 *      :root[data-theme="light"] 側は背景になじむ低彩度のgreen-neutralを使う。
 * R-7: 波形色（--wave-rms / --wave-peak）がテーマ共通の中間色に固定されていると
 *      片テーマで背景に埋もれる。ダーク/ライトで別値を持ち、各テーマの背景
 *      （--bg-2 相当のトラック面）との輝度差が十分であることを固定する。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const CSS_PATH = join(__dirname, 'styles.css');
const css = readFileSync(CSS_PATH, 'utf8');

/** `:root { ... }`（data-theme 修飾なしの最初のブロック）の中身を取り出す。 */
function extractRootBlock(source: string): string {
  const m = source.match(/(?<!\[data-theme="light"\]\s*)\n:root\s*\{([\s\S]*?)\n\}/);
  if (m === null || m[1] === undefined) throw new Error(':root ブロックが見つからない');
  return m[1];
}

/** `:root[data-theme="light"] { ... }` の中身を取り出す。 */
function extractLightBlock(source: string): string {
  const m = source.match(/^:root\[data-theme=(?:"light"|light)\]\s*\{([\s\S]*?)\n\}/m);
  if (m === null || m[1] === undefined) throw new Error(':root[data-theme="light"] ブロックが見つからない');
  return m[1];
}

function readVar(block: string, name: string): string {
  // 最初の `--name:` 定義を拾う（同一ブロック内での再宣言は想定しない）。
  const re = new RegExp(`--${name}:\\s*([^;]+);`);
  const m = block.match(re);
  if (m === null || m[1] === undefined) throw new Error(`--${name} が見つからない`);
  return m[1].trim();
}

/** `rgba(r, g, b, a)` / `rgb(r, g, b)` / `#RRGGBB` を [r,g,b,a] へ。 */
function parseRgba(value: string): [number, number, number, number] {
  const hex = value.match(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/);
  if (hex !== null && hex[1] !== undefined) {
    const n = hex[1].length === 3 ? [...hex[1]].map(digit => digit.repeat(2)).join('') : hex[1];
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16), 1];
  }
  const m = value.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/);
  if (m === null) throw new Error(`rgba() として解釈できない: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

/** sRGB 相対輝度（WCAG 式の簡易版・0..1）。 */
function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const cs = c / 255;
    return cs <= 0.03928 ? cs / 12.92 : Math.pow((cs + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(l1: number, l2: number): number {
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** rgba(fg) を rgb(bg) の上に重ねた見かけ色。 */
function overOpaque(fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] {
  const [r, g, b, a] = fg;
  return [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
}

const root = extractRootBlock(css);
const light = extractLightBlock(css);

describe('R-6: ライトテーマの影トークン（green-neutral化）', () => {
  const shadowTokens = ['shadow-chip', 'shadow-clip', 'shadow-fab', 'shadow-pop'];

  it.each(shadowTokens)('%s はダーク既定と別値を持つ（トークンが実際に切り替わる）', (token) => {
    const darkValue = readVar(root, token);
    const lightValue = readVar(light, token);
    expect(lightValue).not.toBe(darkValue);
  });

  it.each(shadowTokens)('%s のライト値はgreen-neutralで黒系のままではない', (token) => {
    const lightValue = readVar(light, token);
    // box-shadow の値末尾に rgba(...) が入っている想定。
    const [r, g, b] = parseRgba(lightValue);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });
});

describe('R-7: 波形色トークン（テーマ別出し分け・コントラスト）', () => {
  it('--wave-rms はダークとライトで別値を持つ', () => {
    expect(readVar(light, 'wave-rms')).not.toBe(readVar(root, 'wave-rms'));
  });
  it('--wave-peak はダークとライトで別値を持つ', () => {
    expect(readVar(light, 'wave-peak')).not.toBe(readVar(root, 'wave-peak'));
  });

  it('ダーク: --wave-rms はトラック背景（--bg-2）から埋もれない程度に分離する', () => {
    const bg = parseRgba(`rgba(${[0x23, 0x29, 0x27].join(',')},1)`);
    const rms = parseRgba(readVar(root, 'wave-rms'));
    const composited = overOpaque(rms, [bg[0], bg[1], bg[2]]);
    const ratio = contrastRatio(
      relativeLuminance(...composited),
      relativeLuminance(bg[0], bg[1], bg[2]),
    );
    expect(ratio).toBeGreaterThan(1.3);
  });

  it('ライト: --wave-rms はトラック背景（--bg-2）から埋もれない程度に分離する', () => {
    const bg = parseRgba(`rgba(${[0xed, 0xf0, 0xee].join(',')},1)`);
    const rms = parseRgba(readVar(light, 'wave-rms'));
    const composited = overOpaque(rms, [bg[0], bg[1], bg[2]]);
    const ratio = contrastRatio(
      relativeLuminance(...composited),
      relativeLuminance(bg[0], bg[1], bg[2]),
    );
    expect(ratio).toBeGreaterThan(1.3);
  });
});

describe('R-8: 文字トークンは両テーマで AA（4.5:1）を満たす', () => {
  // --fg-3 は最小段だが .native-key / .native-asset-meta / .native-hint など
  // 装飾ではなく情報テキストに使う。地は styles.css の実値（--bg-1 / --bg-2）を読む。
  it.each([['fg-2'], ['fg-3']])('%s は両テーマの --bg-1 / --bg-2 で 4.5:1 以上', (name) => {
    for (const [theme, block] of [['dark', root], ['light', light]] as const) {
      const fg = parseRgba(readVar(block, name));
      for (const bgName of ['bg-1', 'bg-2'] as const) {
        const [br, bg_, bb] = parseRgba(readVar(block, bgName));
        const composited = overOpaque(fg, [br, bg_, bb]);
        const ratio = contrastRatio(relativeLuminance(...composited), relativeLuminance(br, bg_, bb));
        expect(ratio, `${theme} --${name} on --${bgName}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('選択状態の強調', () => {
  it('アプリの CSS に片側の線を作る内側の影が無い', () => {
    const edgeShadow = /\binset\s+(?:-?(?:[1-9]\d*(?:\.\d+)?|0?\.\d+)px\s+0(?:px)?|0(?:px)?\s+-?(?:[1-9]\d*(?:\.\d+)?|0?\.\d+)px)(?:\s+0(?:px)?){0,2}\s+(?=#|[a-z])/gi;
    const hits = readdirSync(__dirname, { encoding: 'utf8', recursive: true }).filter(file => file.endsWith('.css'))
      .flatMap(file => {
        const source = readFileSync(join(__dirname, file), 'utf8');
        return [...source.matchAll(edgeShadow)].map(match => `${file}:${source.slice(0, match.index).split('\n').length}`);
      });
    expect(hits).toEqual([]);
  });

  // 鋼の画面（作業画面・ホーム）は明るい面（--sel-bg）＋太字（2026-11-30 の添削 F14）。
  it.each([
    ['native/native.css', '.native-seg > button[data-selected=true]'],
    ['native/native.css', '.native-asset-row.is-selected .native-asset'],
    ['native/native-caption-panel.css', '.native-caption-panel article.is-selected'],
    ['native/native-studio.css', '.native-trial-candidates .native-text-button[aria-pressed=true]'],
    ['native/native-studio.css', '.native-project-list .fb-item.active'],
  ])('%s の %s は明るい面と太字で選択を示す', (file, selector) => {
    const stylesheet = readFileSync(join(__dirname, file), 'utf8');
    const start = stylesheet.indexOf(selector + ' {');
    expect(start).toBeGreaterThanOrEqual(0);
    const body = stylesheet.slice(start, stylesheet.indexOf('}', start));
    expect(body).toMatch(/background:\s*var\(--sel-bg/);
    expect(body).not.toMatch(/\b(?:border[^:]*|outline|box-shadow):[^;]*var\(--accent(?:[)-]|$)/);
    const bold = selector.endsWith('.fb-item.active') ? stylesheet.slice(stylesheet.indexOf(selector + ' .fb-item-name {')) : body;
    expect(bold).toMatch(/font-weight:\s*700/);
  });

  it.each([
    ['styles.css', '.workspace-mode-button.active'],
    ['styles.css', '.home-card.selected'],
    ['styles.css', '.export-preset.is-active'],
    ['preferences/preferences.css', '.preference-nav button[aria-pressed="true"]'],
  ])('%s の %s は淡い面と文字で選択を示す', (file, selector) => {
    const stylesheet = readFileSync(join(__dirname, file), 'utf8');
    const start = stylesheet.indexOf(selector + ' {');
    expect(start).toBeGreaterThanOrEqual(0);
    const body = stylesheet.slice(start, stylesheet.indexOf('}', start));
    expect(body).toMatch(/background:\s*var\(--accent-tint\)/);
    expect(body).toMatch(/\bcolor:\s*var\(--(?:fg-0|accent-strong)\)/);
    expect(body).not.toMatch(/\b(?:border[^:]*|outline|box-shadow):[^;]*var\(--accent(?:[)-]|$)/);
  });
});

describe('選択と現在地の視認性', () => {
  const mg = readFileSync(join(__dirname, 'native/native-mg.css'), 'utf8');
  const mgDark = extractRootBlock(mg);
  const mgLight = extractLightBlock(mg);

  it.each(['dark', 'light'] as const)('%s の工具とタブは面で3:1、文字で4.5:1を満たす', theme => {
    const block = theme === 'dark' ? mgDark : mgLight;
    const fill = readVar(block, 'mg-choice-fill');
    const mix = /^color-mix\(in srgb,\s*var\(--([\w-]+)\)\s+(\d+)%,\s*var\(--([\w-]+)\)\)$/.exec(fill);
    expect(mix).not.toBeNull();
    const accent = parseRgba(readVar(block, mix![1]!));
    const [r, g, b] = parseRgba(readVar(block, mix![3]!));
    const surface = overOpaque([accent[0], accent[1], accent[2], Number(mix![2]) / 100], [r, g, b]);
    const idle = parseRgba(theme === 'dark' ? '#292929' : readVar(mgLight, 'mg-button-color'));
    const ink = parseRgba(readVar(block, 'accent-on'));
    expect(contrastRatio(relativeLuminance(...surface), relativeLuminance(idle[0], idle[1], idle[2]))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(relativeLuminance(...surface), relativeLuminance(ink[0], ink[1], ink[2]))).toBeGreaterThanOrEqual(4.5);
    expect(mg).toMatch(/\.native-seg>button\[data-selected=true\][^{]*\):enabled\s*\{\s*background:\s*var\(--mg-choice-fill\);\s*color:\s*var\(--accent-on\)/);
  });

  it('強制色では選択面に専用のシステム色を使い、フォーカス輪もシステム色にする', () => {
    expect(mg).toMatch(/@media\s*\(forced-colors:\s*active\)\s*\{[^{}]*\.native-seg>button\[data-selected=true\][^{]*\{[^}]*forced-color-adjust:\s*none;[^}]*background:\s*Highlight;[^}]*color:\s*HighlightText;[^}]*--border-focus:\s*CanvasText;/);
  });

  it('選択した素材タイルの名前はタイルの文字色を受け取る', () => {
    expect(css).toMatch(/\.ml-cell\.selected \.ml-cell-name\s*\{\s*color:\s*inherit;/);
  });

  it('試し表示の選択候補は文字ボタンの色のリセットから外れる', () => {
    const native = readFileSync(join(__dirname, 'native/native.css'), 'utf8');
    const studio = readFileSync(join(__dirname, 'native/native-studio.css'), 'utf8');
    expect(native).toMatch(/\.native-text-button:not\(\.native-trial-candidates \[aria-pressed=true\]\)\s*\{[^}]*background:\s*none!important/);
    expect(studio).toMatch(/\.native-trial-candidates \.native-text-button\[aria-pressed=true\]\s*\{[^}]*background:\s*var\(--sel-bg,var\(--accent-tint\)\);[^}]*color:\s*var\(--fg-0\)/);
  });
});

describe('作業画面（全タブ）とホームの鋼パレット', () => {
  const mg = readFileSync(join(__dirname, 'native/native-mg.css'), 'utf8');
  // ホーム（.native-home-app）も同じ鋼の変数と部品を使う。
  // 鋼は作業画面の全タブとホーム（2026-11-29。それまでは編集タブのトラック配置だけ）。
  // 「AI の準備」（document.body に描かれる）も同じ鋼の変数を受ける（2026-11-30 の添削 F14）。
  const scope = ' :is(.native-workspace:is(.native-mode-review,.native-mode-edit,.native-mode-finish)[data-panel-layout][data-density],.native-home-app,.ai-setup-overlay) {';
  const dark = mg.split(':root' + scope)[1]!;
  const light = mg.split(':root[data-theme=light]' + scope)[1]!;
  const luminance = (color: string) => {
    const [r, g, b] = parseRgba(color);
    return relativeLuminance(r, g, b);
  };

  it.each([['ダーク', dark], ['ライト', light]])('%s のタブは文字、工具と入切は角の灯りで見分けられる', (_, block) => {
    const tone = (name: string) => luminance(readVar(block!, 'steel-' + name));
    const idleText = tone('tab-idle-ink'), selectedText = tone('tab-on-ink');
    expect(tone('tab-face')).toBeGreaterThan(tone('tab-well'));
    expect(contrastRatio(idleText, selectedText)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(idleText, tone('tab-well'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(selectedText, tone('tab-face'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(selectedText, tone('tab-top'))).toBeGreaterThanOrEqual(4.5);
    for (const face of ['choice-idle', 'choice-on']) {
      expect(contrastRatio(tone('led'), tone(face))).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(tone('key-ink'), tone(face))).toBeGreaterThanOrEqual(4.5);
    }
    for (const name of ['bg-0', 'bg-1', 'bg-2', 'fg-0', 'fg-1', 'accent']) {
      const [r, g, b] = parseRgba(readVar(block!, name));
      expect([r, g]).toEqual([b, b]);
    }
  });

  it('静止した銀の縁と、強制色の独立した選択面を持つ', () => {
    expect(readVar(dark, 'steel-silver-rim')).toMatch(/^linear-gradient/);
    expect(dark).toMatch(/\[data-steel-ai-rim\][^{]+\{[^}]*pointer-events:\s*none/);
    expect(dark).toMatch(/@media \(forced-colors: active\)[\s\S]*background: Highlight;\s*color: HighlightText;\s*--border-focus: CanvasText;/);
    expect(mg).toMatch(/\[data-tip\]::after\s*\{\s*forced-color-adjust:\s*auto;/);
  });

  it('銀と金の縁の絵はボタンの大きさに合わせる（左上の切れ端だけを見せない）', () => {
    // 縁の絵（WebGL の 360×120 の静止画）は固有の大きさを持つ。大きさを指定しないとボタンの左上の一角しか写らず、
    // 金属の筋が見えない平らな灰色になり、高い dpr（MacBook Air）では 2 倍に引き伸ばされてにじむ。
    expect(dark).toContain('var(--steel-silver-rim) center / cover border-box');
    expect(dark).toContain('var(--steel-gold-rim) center / cover border-box');
    // AI の帯の下地は金（2026-12-04 の持ち主の決定。流れる縁を描けない間も金の止め絵）。
    expect(dark).toMatch(/\[data-steel-ai\]\[aria-expanded=false\] \{[^}]*background: var\(--steel-gold-rim\) center \/ cover;/);
    expect(dark).not.toMatch(/var\(--steel-(?:silver|gold)-rim\)(?! center \/ cover)/);
  });

  // 2026-12-04 の持ち主の決定（案 2）: 差し色は金。選んだ物と入力中の線、主なボタンの板と縁が金で、再生ヘッドは白のまま。
  it.each([['ダーク', dark, '#c9b580'], ['ライト', light, '#655324']])('%s の差し色は金で、線も主なボタンの文字も読める', (_, block, gold) => {
    const tone = (name: string) => luminance(readVar(block!, name));
    expect(readVar(block!, 'steel-gold')).toBe(gold);
    expect(readVar(block!, 'border-focus')).toBe('var(--steel-gold)');
    for (const ground of ['bg-0', 'bg-1', 'bg-2']) expect(contrastRatio(tone('steel-gold'), tone(ground))).toBeGreaterThanOrEqual(3);
    for (const face of ['top', 'bottom', 'hover-top', 'hover-bottom', 'active-top', 'active-bottom']) {
      expect(contrastRatio(tone('steel-pri-ink'), tone('steel-pri-' + face))).toBeGreaterThanOrEqual(4.5);
    }
    // 再生ヘッド（Track 配置は --mg-accent、Harness 配置は --tone-playhead）は色を持たない。
    const [r, g, b] = parseRgba(readVar(block!, 'mg-accent'));
    expect([r, g]).toEqual([b, b]);
  });
  it('金はアプリのアイコンの主バーの色で、主なボタンの縁と仕上げタブの選択の縁にも同じ金を使う', () => {
    expect(readVar(dark, 'steel-gold')).toBe(/^:root \{[\s\S]*?--mg-accent: (#[0-9a-f]{6});/m.exec(mg)![1]);
    expect(readVar(dark, 'steel-gold-rim')).toMatch(/^linear-gradient/);
    expect([...mg.matchAll(/--tone-sel: (#[0-9a-f]{6});/g)].map(m => m[1])).toEqual(['#c9b580', '#655324']);
    expect(mg).toMatch(/--ptl-sel: var\(--steel-gold, var\(--mg-accent\)\);/);
    // 仕上げタブの選択の縁は、隣り合うレーンとクリップの面のどれとも 3:1 以上。
    const tones = mg.split(/(?=--tone-lane: #)/).slice(1);
    expect(tones).toHaveLength(2);
    for (const tone of tones) {
      const sel = luminance(/--tone-sel: (#[0-9a-f]{6});/.exec(tone)![1]!);
      const grounds = [...tone.matchAll(/--tone-(lane|lane-alt|[a-z]+-face): (#[0-9a-f]{6});/g)];
      expect(grounds.length).toBeGreaterThanOrEqual(11);
      for (const [, name, value] of grounds) expect(contrastRatio(sel, luminance(value!)), name).toBeGreaterThanOrEqual(3);
    }
    // キー操作の枠は、ボタン以外（クリップ・仕切り・一覧の行）も金の線。
    expect(dark).toMatch(/& :focus-visible, [^{]*\{ outline-color: var\(--border-focus\); \}/);
    // 無効の主なボタンは銀の縁に戻す。
    expect(dark).toMatch(/:disabled \{[^}]*var\(--steel-silver-rim\) center \/ cover border-box;/);
  });

  it('タブの溝と普通の操作ボタンを分け、銘板ときめは見本の値を使う', () => {
    expect(dark).toMatch(/\.native-seg:not\(\.native-tools-vertical\)>button \{[^}]*background: transparent;[^}]*font-weight: 400;/);
    expect(dark).toMatch(/\.native-seg:not\(\.native-tools-vertical\)>button\[data-selected=true\]:enabled \{[^}]*font-weight: 700;/);
    // 文字のボタンは標準の 28px（2026-11-30 の添削 F4）。
    expect(dark).toMatch(/\.native-library-actions>button[^{}]*\{[^}]*height: var\(--btn-h-std\);/);
    expect(dark).toContain('background: var(--steel-grain), var(--steel-sheen), linear-gradient');
    // AI の縁は 4px（2.5px では Air で目立たなかった。11/29 の持ち主の報告）。ボタンの外形は変えず、内側の板を縮める。
    expect(dark).toMatch(/\[data-steel-ai\]\[aria-expanded=false\]::before \{[^}]*inset: 4px;[^}]*border-radius: 1px;/);
  });
  it('仕上げタブのカットは赤のまま（鋼が --danger を白にするのは編集タブとホームだけ）', () => {
    expect(dark.split('/* The edit tab and the home show no red')[0]).not.toMatch(/--danger(?:-soft)?:/);
    expect(mg).toMatch(/:root :is\(\.native-workspace\.native-mode-edit,\.native-home-app\) \{\s*--danger: var\(--fg-0\);\s*--danger-soft: var\(--accent-tint\);\s*\}/);
  });
  it('仕上げタブの空きの枠は鋼の実線（点線の枠を使わない）', () => {
    expect(dark).toMatch(/:is\([^)]*\.native-finish-gap-red\.is-preview[^)]*\.native-finish-gap-empty[^)]*\) \{ border-style: solid; \}/);
  });
});
