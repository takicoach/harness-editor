import { describe, it, expect } from 'vitest';
import {
  followScrollLeft,
  wheelAction,
  zoomAnchoredScrollLeft,
  edgeScrollVelocity,
  edgeScrollFrameScale,
  edgeScrollSpeed,
  edgeScrollZone,
  EDGE_ZONE_PX,
  MAX_EDGE_SCROLL_PX,
  MAX_EDGE_SCROLL_FRAME_SCALE,
  wheelZoomFactor,
  WHEEL_ZOOM_MAX_STEP,
  startZoomStretch,
  stretchZoom,
  zoomStretchScale,
  zoomStretchScrollLeft,
  zoomStretchOutOfRange,
  zoomStretchLabelShift,
  zoomStretchEdgeScroll,
  zoomStretchReach,
  ZOOM_STRETCH_MAX,
  ZOOM_STRETCH_MIN,
} from './timelineScroll';
import { MAX_PX_PER_FRAME } from './timelineGeometry';

describe('followScrollLeft', () => {
  // 可視幅 1000・anchor 0.45 → anchor 線は X=450。
  it('ヘッドが anchor 線より左なら 0（先頭は左から流れる）', () => {
    expect(followScrollLeft(100, 1000, 5000, 0.45)).toBe(0);
    expect(followScrollLeft(450, 1000, 5000, 0.45)).toBe(0);
  });

  it('anchor 線を越えるとヘッドを anchor 位置へ寄せる scrollLeft を返す', () => {
    // playheadX 1450 → desired = 1450 - 450 = 1000。
    expect(followScrollLeft(1450, 1000, 5000, 0.45)).toBe(1000);
  });

  it('末尾では scrollWidth - clientWidth でクランプ（行き過ぎない）', () => {
    // max = 5000 - 1000 = 4000。desired = 4900 - 450 = 4450 → 4000 にクランプ。
    expect(followScrollLeft(4900, 1000, 5000, 0.45)).toBe(4000);
  });

  it('コンテンツが可視幅以下なら常に 0（スクロール不要）', () => {
    expect(followScrollLeft(900, 1000, 800, 0.45)).toBe(0);
  });
});

describe('zoomAnchoredScrollLeft', () => {
  // ガター 88・可視幅 1000。アンカーはコンテンツ X=1088（＝ガター右 1000px の位置）を
  // 画面左から 400px の所で掴んでいる状態（scrollLeft は 688）。
  const base = { anchorContentX: 1088, viewportOffset: 400, gutter: 88, clientWidth: 1000, scrollWidth: 100000 };

  it('2 倍ズームでもアンカーは画面上の同じ位置に留まる', () => {
    // ガター右の距離 1000 → 2000。アンカーのコンテンツ X は 2088。
    // 画面左から 400px に留めるので scrollLeft = 2088 - 400 = 1688。
    expect(zoomAnchoredScrollLeft({ ...base, ratio: 2 })).toBe(1688);
  });

  it('0.5 倍ズームでもアンカーは画面上の同じ位置に留まる', () => {
    // 1000 → 500。アンカー 588 − 400 = 188。
    expect(zoomAnchoredScrollLeft({ ...base, ratio: 0.5 })).toBe(188);
  });

  it('ratio=1 なら現在のスクロール位置を保つ', () => {
    expect(zoomAnchoredScrollLeft({ ...base, ratio: 1 })).toBe(688);
  });

  it('先頭付近では負にならず 0 でクランプ', () => {
    expect(zoomAnchoredScrollLeft({ ...base, anchorContentX: 100, viewportOffset: 400, ratio: 0.5 })).toBe(0);
  });

  it('末尾では scrollWidth - clientWidth でクランプ', () => {
    // 縮小後の全幅が可視幅を少ししか超えない場合。
    expect(zoomAnchoredScrollLeft({ ...base, ratio: 2, scrollWidth: 1500 })).toBe(500);
  });
});

describe('wheelAction', () => {
  const base = { ctrlKey: false, metaKey: false, shiftKey: false, deltaX: 0, deltaY: 0 };

  it('Ctrl＋上ホイールはズームイン（factor>1・量に比例）', () => {
    expect(wheelAction({ ...base, ctrlKey: true, deltaY: -10 })).toEqual({ kind: 'zoom', factor: wheelZoomFactor(-10) });
    expect(wheelZoomFactor(-10)).toBeGreaterThan(1);
  });

  it('Cmd＋下ホイールはズームアウト（factor<1）', () => {
    const a = wheelAction({ ...base, metaKey: true, deltaY: 10 });
    expect(a.kind).toBe('zoom');
    expect(a.kind === 'zoom' && a.factor).toBeCloseTo(1 / wheelZoomFactor(-10));
  });

  it('Shift＋縦ホイールは横パン（縦量を dx へ）', () => {
    expect(wheelAction({ ...base, shiftKey: true, deltaY: 40 })).toEqual({ kind: 'pan', dx: 40 });
  });

  it('素の縦ホイールは native（縦スクロールに委ねる＝下が下）', () => {
    expect(wheelAction({ ...base, deltaY: 40 })).toEqual({ kind: 'native' });
  });

  it('横スワイプ（deltaX 主体）は native（ブラウザ標準の横スクロール）', () => {
    expect(wheelAction({ ...base, deltaX: 40, deltaY: 2 })).toEqual({ kind: 'native' });
  });
});

describe('wheelZoomFactor（ホイールの量→倍率）', () => {
  it('倍率の対数がホイールの量に比例する（半分の量を 2 回 = 1 回ぶん）', () => {
    expect(wheelZoomFactor(-10)).toBeCloseTo(Math.exp(0.1), 10);
    expect(wheelZoomFactor(-5) ** 2).toBeCloseTo(wheelZoomFactor(-10), 10);
    expect(wheelZoomFactor(-3) * wheelZoomFactor(3)).toBeCloseTo(1, 10);
    expect(wheelZoomFactor(0)).toBe(1);
  });

  it('1 回のイベントは前の段階（×1.2）より大きく動かない（マウスの 1 目盛り = 前と同じ）', () => {
    expect(WHEEL_ZOOM_MAX_STEP).toBe(1.2);
    expect(wheelZoomFactor(-40)).toBeCloseTo(1.2, 10);
    expect(wheelZoomFactor(-1000)).toBeCloseTo(1.2, 10);
    expect(wheelZoomFactor(40)).toBeCloseTo(1 / 1.2, 10);
  });

  it('行・ページ単位の量は px に直してから比べる。数でない量は 1', () => {
    expect(wheelZoomFactor(-1, 1)).toBeCloseTo(Math.exp(0.16), 10);
    expect(wheelZoomFactor(-1, 2)).toBeCloseTo(1.2, 10);
    expect(wheelZoomFactor(Number.NaN)).toBe(1);
  });
});

describe('ズームの伸び縮み（指を動かしている間・止まった時に確定）', () => {
  // ズーム 2・送り 800・名前欄 132・画面 1000・全幅 4000。ポインターは画面の 700px（中身の座標 1500）。
  const vp = { gutter: 132, scrollLeft: 800, clientWidth: 1000, scrollWidth: 4000 };
  const visual = (s: ReturnType<typeof startZoomStretch>, x: number) => zoomStretchScale(s) * x + s.shift;

  it('ポインターの下の点は伸び縮みの間も確定の後も同じ場所に留まる', () => {
    const s = stretchZoom(startZoomStretch(2), 1500, 1.2, vp);
    expect(s.zoom).toBeCloseTo(2.4, 10);
    expect(visual(s, 1500)).toBeCloseTo(1500, 10);
    // 確定: ポインターの下のコマ（(1500-132)/2 = 684）が、新しいズームでも画面の 700px に来る（前の段階式と同じ値）。
    const left = zoomStretchScrollLeft(s, vp);
    expect(left).toBeCloseTo(1073.6, 6);
    expect(132 + 684 * 2.4 - left).toBeCloseTo(700, 6);
  });

  it('続けて伸ばすと倍率は掛け合わせ（同じ点なら 1 回でまとめて伸ばしたのと同じ）', () => {
    const twice = stretchZoom(stretchZoom(startZoomStretch(2), 1500, 1.1, vp), 1500, 1.1, vp);
    const once = stretchZoom(startZoomStretch(2), 1500, 1.21, vp);
    expect(twice.zoom).toBeCloseTo(once.zoom, 10);
    expect(twice.shift).toBeCloseTo(once.shift, 10);
    expect(zoomStretchScrollLeft(twice, vp)).toBeCloseTo(zoomStretchScrollLeft(once, vp), 6);
  });

  it('ズームの上限・下限で止まる（伸び縮みも確定と同じ値まで）', () => {
    let s = stretchZoom(startZoomStretch(11), 1500, 1.2, vp);
    expect(s.zoom).toBe(MAX_PX_PER_FRAME);
    const atMax = s;
    s = stretchZoom(s, 1500, 1.2, vp);
    expect(s).toEqual(atMax);
  });

  it('先頭より左へは送れない: 0 秒が名前欄の右端から離れない（確定で跳ばない）', () => {
    const start = { ...vp, scrollLeft: 0 };
    const s = stretchZoom(startZoomStretch(2), 500, 0.5, start);
    expect(zoomStretchScrollLeft(s, start)).toBe(0);
    expect(visual(s, 132)).toBeCloseTo(132, 10);
  });

  it('末尾より右へは送れない（伸び縮みの後の全幅で数える）', () => {
    const end = { ...vp, scrollLeft: 3000 };
    const s = stretchZoom(startZoomStretch(2), 3900, 0.8, end);
    const width = 132 + (4000 - 132) * 0.8;
    expect(zoomStretchScrollLeft(s, end)).toBeCloseTo(width - 1000, 6);
  });

  it('短いタイムラインが画面に収まっている時は、送れる幅を中身の実際の幅（最小 800px を含む）で数える（確定で跳ばない）', () => {
    // 画面 1200・名前欄 132。中身は 132 + max(800, コマ数×ズーム)。収まっている間は要素の scrollWidth が画面の幅（1200）になる。
    const fits = { gutter: 132, scrollLeft: 0, clientWidth: 1200, scrollWidth: 1200 };
    const short = { ...fits, contentWidthAt: (zoom: number) => 132 + Math.max(800, 300 * zoom) };
    const s = stretchZoom(startZoomStretch(2), 600, 1.2, short);
    // 拡大しても 132 + 800 で画面に収まる: 送り量は 0 のまま、0 秒は名前欄の右端に留まる。
    expect(zoomStretchScrollLeft(s, short)).toBe(0);
    expect(visual(s, 132)).toBeCloseTo(132, 10);
    // 拡大で画面を少し越える中身（500 コマ: 1000px → 1200px）は、越えた分（132 + 1200 - 1200 = 132px）までしか送らない。
    const longer = { ...fits, contentWidthAt: (zoom: number) => 132 + Math.max(800, 500 * zoom) };
    const right = stretchZoom(startZoomStretch(2), 1190, 1.2, longer);
    expect(zoomStretchScrollLeft(right, longer)).toBeCloseTo(132, 6);
    // 伸び縮みの見た目（送り量 0 のまま）と確定の後の位置が同じ（どの点でも跳ばない）。
    for (const x of [132, 600, 1100]) expect(visual(right, x)).toBeCloseTo(132 + (x - 132) * 1.2 - zoomStretchScrollLeft(right, longer), 6);
  });

  it('縮める伸び縮みで新しく見えてくる範囲は、見えている時間の領域の外へ zoomStretchReach までに収まる（確定する 0.5 倍まで）', () => {
    const area = vp.clientWidth - vp.gutter, reach = zoomStretchReach(area);
    expect(reach).toBeCloseTo(area, 10);
    for (const pointer of [0, .25, .55, 1]) for (const factor of [1 / 1.2, 1 / 1.44, .55, .5]) {
      const x = vp.scrollLeft + vp.gutter + pointer * area, s = stretchZoom(startZoomStretch(2), x, factor, vp), scale = zoomStretchScale(s);
      // 中身の座標で見えている範囲（時間の領域）。
      const from = (vp.scrollLeft + vp.gutter - s.shift) / scale, to = (vp.scrollLeft + vp.clientWidth - s.shift) / scale;
      expect(from).toBeGreaterThanOrEqual(vp.scrollLeft + vp.gutter - reach - 1e-6);
      expect(to).toBeLessThanOrEqual(vp.scrollLeft + vp.clientWidth + reach + 1e-6);
    }
  });

  it('伸び縮みが大きくなり過ぎたら途中でも確定する', () => {
    expect(ZOOM_STRETCH_MAX).toBe(4);
    expect(ZOOM_STRETCH_MIN).toBe(0.5);
    expect(zoomStretchOutOfRange({ from: 1, zoom: 4.3, shift: 0 })).toBe(true);
    expect(zoomStretchOutOfRange({ from: 1, zoom: 0.45, shift: 0 })).toBe(true);
    expect(zoomStretchOutOfRange({ from: 1, zoom: 3.9, shift: 0 })).toBe(false);
    expect(zoomStretchOutOfRange({ from: 1, zoom: 0.55, shift: 0 })).toBe(false);
  });

  it('名前欄は伸び縮みさせない: 打ち消しの移動と 1/倍率 で、見える位置は送り量・幅はそのまま', () => {
    const s = stretchZoom(startZoomStretch(2), 1500, 1.2, vp), scale = zoomStretchScale(s);
    const tx = zoomStretchLabelShift(vp.scrollLeft, s);
    expect(scale * (vp.scrollLeft + tx) + s.shift).toBeCloseTo(vp.scrollLeft, 10);
    expect(scale * (vp.scrollLeft + tx + 132 / scale) + s.shift).toBeCloseTo(vp.scrollLeft + 132, 10);
  });

  it('全体が収まる倍率（minZoom）より小さく縮めない（右に何も無い所を見せた後、確定で床へ引き上げられて跳ばない）', () => {
    let s = startZoomStretch(2);
    for (let i = 0; i < 10; i++) s = stretchZoom(s, vp.scrollLeft + 500, 1 / 1.2, { ...vp, minZoom: 1.5 });
    expect(s.zoom).toBe(1.5);
    // 既に床より小さい倍率からは、それ以上縮めない（床へ引き上げもしない）
    const below = startZoomStretch(1);
    expect(stretchZoom(below, vp.scrollLeft + 500, 1 / 1.2, { ...vp, minZoom: 1.5 })).toBe(below);
    expect(stretchZoom(below, vp.scrollLeft + 500, 1.2, { ...vp, minZoom: 1.5 }).zoom).toBeCloseTo(1.2);
  });

  it('名前欄の下を切る位置: 伸び縮みの中の座標で、見える名前欄の右端に当たる', () => {
    for (const factor of [0.6, 1.2, 3]) {
      const s = stretchZoom(startZoomStretch(2), 1500, factor, vp);
      const scroll = zoomStretchEdgeScroll(vp.scrollLeft, vp.gutter, s);
      expect(visual(s, scroll + vp.gutter)).toBeCloseTo(vp.scrollLeft + vp.gutter, 10);
    }
  });
});

describe('edgeScrollVelocity（端ドラッグ自動スクロール・edge-autoscroll）', () => {
  // 可視域 [100, 1100]（幅 1000）。端ゾーンは左 [100,140] / 右 [1060,1100]。
  const L = 100;
  const R = 1100;

  it('定数は設計どおり（ゾーン 40px・最大 20px/フレーム）', () => {
    expect(EDGE_ZONE_PX).toBe(40);
    expect(MAX_EDGE_SCROLL_PX).toBe(20);
  });

  it('ゾーン外（中央）は 0＝スクロールしない', () => {
    expect(edgeScrollVelocity(600, L, R)).toBe(0);
  });

  it('ゾーン境界ちょうどは 0（ゾーンに入った瞬間は速度ゼロから始まる）', () => {
    expect(edgeScrollVelocity(L + EDGE_ZONE_PX, L, R)).toBe(0);
    expect(edgeScrollVelocity(R - EDGE_ZONE_PX, L, R)).toBe(0);
  });

  it('左端は負（左へスクロール）・端ちょうどで最大速度', () => {
    expect(edgeScrollVelocity(L, L, R)).toBe(-MAX_EDGE_SCROLL_PX);
  });

  it('右端は正（右へスクロール）・端ちょうどで最大速度', () => {
    expect(edgeScrollVelocity(R, L, R)).toBe(MAX_EDGE_SCROLL_PX);
  });

  it('深さに比例する（ゾーンの半分の深さなら半分の速度）', () => {
    expect(edgeScrollVelocity(L + EDGE_ZONE_PX / 2, L, R)).toBe(-MAX_EDGE_SCROLL_PX / 2);
    expect(edgeScrollVelocity(R - EDGE_ZONE_PX / 2, L, R)).toBe(MAX_EDGE_SCROLL_PX / 2);
  });

  it('可視域の外へ出ても最大速度でクランプ（暴走させない）', () => {
    expect(edgeScrollVelocity(L - 500, L, R)).toBe(-MAX_EDGE_SCROLL_PX);
    expect(edgeScrollVelocity(R + 500, L, R)).toBe(MAX_EDGE_SCROLL_PX);
  });

  it('可視域が端ゾーン 2 つ分より狭いときは近い方の端が勝つ', () => {
    // 幅 50（[0,50]）→ 左右のゾーンが重なる。x=10 は左端に近い＝負。
    expect(edgeScrollVelocity(10, 0, 50)).toBeLessThan(0);
    // x=40 は右端に近い＝正。
    expect(edgeScrollVelocity(40, 0, 50)).toBeGreaterThan(0);
  });

  it('非有限値・幅ゼロは 0（計測前でも壊れない）', () => {
    expect(edgeScrollVelocity(Number.NaN, L, R)).toBe(0);
    expect(edgeScrollVelocity(600, Number.NaN, R)).toBe(0);
    expect(edgeScrollVelocity(0, 0, 0)).toBe(0);
  });
});

describe('edgeScrollFrameScale（可変フレームレートの正規化）', () => {
  it('初回フレーム（前回時刻なし）は 1 倍', () => {
    expect(edgeScrollFrameScale(null)).toBe(1);
  });

  it('60Hz（16.67ms）はちょうど 1 倍＝速度定数の意味を変えない', () => {
    expect(edgeScrollFrameScale(1000 / 60)).toBe(1);
  });

  it('30Hz（33.3ms）は 2 倍＝実時間あたりのスクロール速度が揃う', () => {
    expect(edgeScrollFrameScale(1000 / 30)).toBeCloseTo(2, 10);
  });

  it('120Hz（8.33ms）は 0.5 倍＝高リフレッシュで倍速にならない', () => {
    expect(edgeScrollFrameScale(1000 / 120)).toBeCloseTo(0.5, 10);
  });

  it('タブ復帰などの巨大 dt は上限でクランプ（一気に飛ばさない）', () => {
    expect(edgeScrollFrameScale(5000)).toBe(MAX_EDGE_SCROLL_FRAME_SCALE);
    expect(MAX_EDGE_SCROLL_FRAME_SCALE).toBe(3);
  });

  it('0・負・非有限は 1 倍（計測不能時は等倍で素通し）', () => {
    expect(edgeScrollFrameScale(0)).toBe(1);
    expect(edgeScrollFrameScale(-16)).toBe(1);
    expect(edgeScrollFrameScale(Number.NaN)).toBe(1);
  });
});

describe('edgeScrollSpeed', () => {
  // 可視域 X=100..1100・Y=0..400、ガター 120、zone=80 明示 / maxSpeed=1600。
  const base = { rect: { left: 100, right: 1100, top: 0, bottom: 400 }, gutter: 120, pointerY: 200, zone: 80 };

  it('中央付近では 0（不用意に動かない）', () => {
    expect(edgeScrollSpeed({ ...base, pointerX: 600 })).toBe(0);
  });

  it('右端に近いほど速く右へ（端で最速）', () => {
    const mid = edgeScrollSpeed({ ...base, pointerX: 1060 });
    const near = edgeScrollSpeed({ ...base, pointerX: 1090 });
    expect(mid).toBeGreaterThan(0);
    expect(near).toBeGreaterThan(mid);
    expect(edgeScrollSpeed({ ...base, pointerX: 1100 })).toBe(1600);
  });

  it('発動域の入り口は 0 でごく低速から立ち上がる（2乗）', () => {
    expect(edgeScrollSpeed({ ...base, pointerX: 1020 })).toBe(0);
    expect(edgeScrollSpeed({ ...base, pointerX: 1060 })).toBeCloseTo(1600 * 0.25);
  });

  it('左の発動域はガターの右端から数え、負（左へ）を返す', () => {
    // ガター右端（X=220）が最速、そこから 80px 右（X=300）で 0 に戻る。
    expect(edgeScrollSpeed({ ...base, pointerX: 220 })).toBe(-1600);
    expect(edgeScrollSpeed({ ...base, pointerX: 260 })).toBeCloseTo(-1600 * 0.25);
    expect(edgeScrollSpeed({ ...base, pointerX: 300 })).toBe(0);
    // ガターの上（見出し列）では発動しない。
    expect(edgeScrollSpeed({ ...base, pointerX: 150 })).toBe(0);
  });

  it('可視域の外（上下・左右）では 0＝即停止', () => {
    expect(edgeScrollSpeed({ ...base, pointerX: 1090, pointerY: 500 })).toBe(0);
    expect(edgeScrollSpeed({ ...base, pointerX: 1200 })).toBe(0);
    expect(edgeScrollSpeed({ ...base, pointerX: 50 })).toBe(0);
  });

  it('可視域が狭い時は発動域を半分ずつに分ける（左右の取り合いを防ぐ）', () => {
    const narrow = { rect: { left: 0, right: 200, top: 0, bottom: 400 }, gutter: 120, pointerY: 200, zone: 80 };
    // inner=80 → z=40。中点 X=160 はどちらの域にも食い込まず 0。
    expect(edgeScrollSpeed({ ...narrow, pointerX: 160 })).toBe(0);
    expect(edgeScrollSpeed({ ...narrow, pointerX: 200 })).toBe(1600);
    expect(edgeScrollSpeed({ ...narrow, pointerX: 120 })).toBe(-1600);
  });
});

describe('edgeScrollZone', () => {
  it('可視幅の 4%（画面が小さいほど発動域も狭い）', () => {
    expect(edgeScrollZone(1000)).toBe(40);
  });

  it('広い画面（4K 等）では 64px で頭打ち', () => {
    expect(edgeScrollZone(3000)).toBe(64);
  });

  it('狭い画面でも 28px は確保（狙えなくならない）', () => {
    expect(edgeScrollZone(300)).toBe(28);
    expect(edgeScrollZone(0)).toBe(28);
  });
});

describe('edgeScrollSpeed の既定 zone', () => {
  it('zone 省略時は可視幅から自動算出する', () => {
    // 可視域 1120px・ガター 120 → inner 1000 → zone 40。
    const auto = { rect: { left: 0, right: 1120, top: 0, bottom: 400 }, gutter: 120, pointerY: 200 };
    expect(edgeScrollSpeed({ ...auto, pointerX: 1080 })).toBe(0);
    expect(edgeScrollSpeed({ ...auto, pointerX: 1100 })).toBeCloseTo(1600 * 0.25);
    expect(edgeScrollSpeed({ ...auto, pointerX: 1120 })).toBe(1600);
  });
});
