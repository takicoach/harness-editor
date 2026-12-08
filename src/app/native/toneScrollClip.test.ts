// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { TONE_CLIP_FAR_LEFT, TONE_CLIP_FAR_RIGHT, TONE_CLIP_MARGIN, ToneScrollClip, toneClipLeft } from './toneScrollClip';

describe('toneClipLeft（名前欄の右端 edge より左へ回り込んだ分の切り幅）', () => {
  it('名前欄の右端をまたぐ・近い要素は、ちょうど edge − x を切る', () => {
    expect(toneClipLeft(532, 500, 100)).toBe('32px');
    expect(toneClipLeft(532, 532 + TONE_CLIP_MARGIN - 1, 100)).toBe(`${-(TONE_CLIP_MARGIN - 1)}px`);
    expect(toneClipLeft(532, 532 - 100 - TONE_CLIP_MARGIN + 1, 100)).toBe(`${100 + TONE_CLIP_MARGIN - 1}px`);
  });
  it('右端より十分右の要素は切らない（固定の値なので、スクロールしても書き直さない）', () => {
    expect(toneClipLeft(532, 532 + TONE_CLIP_MARGIN, 100)).toBe(TONE_CLIP_FAR_RIGHT);
    expect(toneClipLeft(0, 5000, 10)).toBe(TONE_CLIP_FAR_RIGHT);
  });
  it('幅が分からない時は、十分右なら切らず、それ以外はちょうどの切り幅（全部切る値は使わない）', () => {
    expect(toneClipLeft(532, 532 + TONE_CLIP_MARGIN, null)).toBe(TONE_CLIP_FAR_RIGHT);
    expect(toneClipLeft(10000, 0, null)).toBe('10000px');
  });
  it('自分の座標が中身の k 倍の要素（伸び縮み中に打ち消した線）は、切り幅も k 倍・幅は 1/k で数える', () => {
    expect(toneClipLeft(532, 500, 1, 2)).toBe('64px');
    expect(toneClipLeft(532, 532 - 3 - TONE_CLIP_MARGIN, 4, 2)).toBe(TONE_CLIP_FAR_LEFT);
    expect(toneClipLeft(532, 532 - 3 - TONE_CLIP_MARGIN, 8, 2)).toBe(`${(3 + TONE_CLIP_MARGIN) * 2}px`);
  });
  it('すっかり名前欄の下（より左）へ入った要素は全部切る（固定の値）', () => {
    expect(toneClipLeft(532, 532 - 100 - TONE_CLIP_MARGIN, 100)).toBe(TONE_CLIP_FAR_LEFT);
    expect(toneClipLeft(10000, 0, 3000)).toBe(TONE_CLIP_FAR_LEFT);
  });
});

describe('ToneScrollClip（読む要素だけに書く）', () => {
  afterEach(() => { document.body.innerHTML = ''; });
  const setup = () => {
    document.body.innerHTML = `<div class="native-timeline-content">
      <div class="native-ruler" id="ruler"><span id="tick" style="left:132px;--tone-x:132px"></span></div>
      <div class="native-track" id="track" style="--tone-face:x">
        <div class="native-track-label" id="label"><span id="name">名前</span></div>
        <div id="near" style="left:150px;--tone-x:150px;width:100px"><span id="inner"></span></div>
        <div id="far" style="left:3000px;--tone-x:3000px;width:100px"></div>
      </div>
      <div class="native-playhead" id="playhead" style="left:400px;--tone-x:400px"></div>
      <div class="native-timeline-zoom-band" id="band"></div>
    </div>`;
    const content = document.querySelector<HTMLElement>('.native-timeline-content')!;
    for (const el of content.querySelectorAll<HTMLElement>('[style*="--tone-x"]')) Object.defineProperty(el, 'offsetWidth', { configurable: true, value: el.id === 'tick' || el.id === 'playhead' ? 1 : 100 });
    const byId = (id: string) => document.getElementById(id)!;
    return { content, byId };
  };

  it('段には送った量、時間軸の描画には切り幅を書く。中身・名前欄・クリップの中身には書かない', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    sync.sync(40);
    expect(byId('ruler').style.getPropertyValue('--tone-scroll-left')).toBe('40px');
    expect(byId('track').style.getPropertyValue('--tone-scroll-left')).toBe('40px');
    expect(byId('track').style.getPropertyValue('--tone-face')).toBe('x');
    expect(byId('near').style.getPropertyValue('--tone-clip-left')).toBe('22px');
    expect(byId('tick').style.getPropertyValue('--tone-clip-left')).toBe('40px');
    expect(byId('far').style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_RIGHT);
    for (const id of ['label', 'name', 'inner', 'band']) expect(byId(id).getAttribute('style') ?? '', id).not.toMatch(/--tone-(scroll-left|clip-left)/);
    expect(content.getAttribute('style')).toBeNull();
  });

  it('値が変わらない要素には書き直さない（遠い要素はスクロールしても触らない）', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    sync.sync(0);
    const writes: string[] = [];
    for (const id of ['near', 'far', 'tick', 'playhead', 'ruler', 'track']) {
      const style = byId(id).style, set = style.setProperty.bind(style);
      style.setProperty = (name: string, value: string | null, priority?: string) => { writes.push(`${id}:${name}`); set(name, value, priority); };
    }
    sync.sync(0);
    expect(writes).toEqual([]);
    sync.sync(10);
    expect(writes.sort()).toEqual(['near:--tone-clip-left', 'ruler:--tone-scroll-left', 'tick:--tone-clip-left', 'track:--tone-scroll-left']);
    expect(byId('playhead').style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_RIGHT);
  });

  it('描き直しで要素が変わったら refresh で拾い直し、今の送り量で書く', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    sync.sync(2000);
    const track = byId('track');
    const added = document.createElement('div');
    added.setAttribute('style', 'left:2100px;--tone-x:2100px;width:100px');
    Object.defineProperty(added, 'offsetWidth', { value: 100 });
    track.appendChild(added);
    sync.refresh(content, 132, 2000);
    expect(added.style.getPropertyValue('--tone-clip-left')).toBe('32px');
    expect(byId('near').style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_LEFT);
  });

  it('描き直しの直後は幅を測らず、ちょうどの切り幅を書く。幅の指定が変わった要素は前に測った幅を使わない', () => {
    const { content, byId } = setup();
    const near = byId('near');
    let width = 100, reads = 0;
    Object.defineProperty(near, 'offsetWidth', { configurable: true, get: () => { reads++; return width; } });
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 2000);
    expect(reads).toBe(0);
    // 十分右の要素は、幅を測らずに切らない値（far は x=3000 > 2132+余裕）。
    expect(byId('far').style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_RIGHT);
    expect(near.style.getPropertyValue('--tone-clip-left')).toBe('1982px');
    sync.sync(2000);
    expect(reads).toBe(1);
    expect(near.style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_LEFT);
    // 同じ位置・同じ幅の指定なら測り直さない。
    sync.refresh(content, 132, 2000); sync.sync(2001);
    expect(reads).toBe(1);
    // 端を伸ばした（幅の指定が変わった）: 右側が名前欄の右に出ているので、全部は切らない。
    near.style.width = '3000px'; width = 3000;
    sync.refresh(content, 132, 2001);
    expect(near.style.getPropertyValue('--tone-clip-left')).toBe('1983px');
    sync.sync(2001);
    expect(near.style.getPropertyValue('--tone-clip-left')).toBe('1983px');
  });

  it('moveLeaf: transform で動かした要素（再生中の再生ヘッド）は、動いた先の位置で切り幅を書き、以後のスクロールでもその位置で計る', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    const playhead = byId('playhead');
    expect(playhead.style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_RIGHT);
    // 送り量 600（名前欄の右端は 732）。元の位置 400 なら全部切るが、動いた先 750 は右端に近いのでちょうどの切り幅。
    sync.sync(600);
    expect(playhead.style.getPropertyValue('--tone-clip-left')).toBe(TONE_CLIP_FAR_LEFT);
    sync.moveLeaf(playhead, 750);
    expect(playhead.style.getPropertyValue('--tone-clip-left')).toBe('-18px');
    sync.sync(650);
    expect(playhead.style.getPropertyValue('--tone-clip-left')).toBe('32px');
    // 拾っていない要素は何もしない
    expect(() => sync.moveLeaf(document.createElement('div'), 10)).not.toThrow();
  });

  it('伸び縮みの途中に描き直し（refresh）が入っても、同じ要素の倍率（scaleLeaf）は引き継ぐ（逆の倍率の transform は要素に残っている）', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    sync.scaleLeaf(byId('playhead'), 2);
    sync.sync(300);
    expect(byId('playhead').style.getPropertyValue('--tone-clip-left')).toBe('64px');
    sync.refresh(content, 132);
    expect(byId('playhead').style.getPropertyValue('--tone-clip-left')).toBe('64px');
    sync.sync(310);
    expect(byId('playhead').style.getPropertyValue('--tone-clip-left')).toBe('84px');
    sync.scaleLeaf(byId('playhead'), null);
    sync.refresh(content, 132);
    expect(byId('playhead').style.getPropertyValue('--tone-clip-left')).toBe('42px');
  });

  it('切る時（Track 系の配置）は書いた値を消す', () => {
    const { content, byId } = setup();
    const sync = new ToneScrollClip();
    sync.refresh(content, 132, 0);
    sync.sync(40);
    sync.clear();
    expect(byId('near').style.getPropertyValue('--tone-clip-left')).toBe('');
    expect(byId('track').style.getPropertyValue('--tone-scroll-left')).toBe('');
  });
});
