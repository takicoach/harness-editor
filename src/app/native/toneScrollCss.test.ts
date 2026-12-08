import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// タイムラインを滑らかにする 段階 1-1（.sdd/tl-gpu/AUDIT.md §3 の B）。Harness 配置＋背景を透かすの横の送り量は、中身に受け継ぐ値として
// 書くとスクロールのたびに中身の全要素の見た目の計算がやり直しになる。受け継がない値にして、toneScrollClip.ts が読む要素だけに書く。
// 実際の見た目（名前欄の下に透けない）は tests/native-timeline-tone.spec.ts、速さは scripts/timeline-frame-perf.ts で確かめる。
const css = readFileSync(resolve(__dirname, 'native-mg.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const timeline = readFileSync(resolve(__dirname, 'NativeTimeline.tsx'), 'utf8');
const property = (name: string) => { const match = new RegExp(`@property\\s+${name}\\s*\\{([^}]*)\\}`).exec(css); if (!match) throw new Error(`${name} の登録が無い`); return match[1]!; };

it('送り量・段の地・切り幅は子へ受け継がない値として登録する', () => {
  expect(property('--tone-scroll-left')).toMatch(/inherits:\s*false/);
  expect(property('--tone-scroll-left')).toMatch(/initial-value:\s*0px/);
  expect(property('--tone-row-paint')).toMatch(/inherits:\s*false/);
  expect(property('--tone-clip-left')).toMatch(/inherits:\s*false/);
  // 初期値なし: 書かれる前は clip-path の代わりの式（送り 0 の時の値）が効く。
  expect(property('--tone-clip-left')).not.toMatch(/initial-value/);
});

it('中身（全要素の親）には送り量も、それから作る受け継ぐ値も置かない', () => {
  expect(timeline).not.toContain("'--tone-scroll-left'");
  expect(css).not.toMatch(/--tone-clip-edge/);
  expect(css).not.toMatch(/--tone-scroll-left:/);
});

it('名前欄の下へ回り込んだ描画は、書かれた切り幅で切る（書かれる前は送り 0 の時の値）', () => {
  expect(css).toMatch(/& \[style\*="--tone-x"\]\s*\{\s*clip-path:\s*inset\(-100vh -100vw -100vh var\(--tone-clip-left, calc\(var\(--native-track-label-w, 132px\) - var\(--tone-x\)\)\)\);/);
  expect(css).toMatch(/--tone-row-paint:\s*linear-gradient\(to right, transparent calc\(var\(--tone-scroll-left\) \+ var\(--native-track-label-w, 132px\)\)/);
});

it('接合部の ▼ は自分の幅の半分だけ左へずらして描く（translateX(-50%)）ので、切り幅も半分足す', () => {
  expect(css).toMatch(/& \.native-scene-fade-join\[style\*="--tone-x"\]\s*\{\s*clip-path:\s*inset\(-100vh -100vw -100vh calc\(var\(--tone-clip-left, calc\(var\(--native-track-label-w, 132px\) - var\(--tone-x\)\)\) \+ 50%\)\);/);
});

// 透過の入の規則の根元（作業画面）を :has() で選ぶと、その下の規則（段・[style*="--tone-x"] ほか数千の要素）が「:has() の結果しだい」になり、
// タイムラインの中に要素を 1 つ足す・外すたびに Chrome がそれら全部の見た目を計算し直す（300 本で 1 回 20〜35ms・初めて見えたタイルの絵や波形が届くたびにコマ落ち）。
// 始めの画面（.native-start）を出している間は、作業画面の要素が data-native-start を持つ（NativeWorkspace.tsx）。それで見分ける。
it('透過の入の規則は、作業画面を :has() ではなく属性で選ぶ（要素の出し入れで全体を計算し直さない）', () => {
  const rule = /:root:root\[data-glass\] \.native-workspace[^{]*\{/.exec(css)?.[0] ?? '';
  expect(rule).toContain(':not([data-native-start])');
  expect(rule).not.toContain(':has(');
});
