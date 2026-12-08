import {describe, expect, it} from 'vitest';
import {applySequenceCommand} from '../../../core/sequence/commands';
import type {SequenceClip, SequenceDocument} from '../../../core/sequence/model';
import {fixture} from '../../../core/sequence/fixtures';
import {DEFAULT_TEXT_APPEARANCE} from '../../../core/sequence/model';
import {DEFAULT_MAIN_LAYOUT} from '../../../core/mainLayout';
import {DEFAULT_COLOR_GRADE} from '../../../core/colorGrade';
import {rational as r} from '../../../core/sequence/time';
import {twoClipDocument} from '../__fixtures__/transitionFixture';
import {EFFECT_ENTRIES} from './effectCatalog';
import {planEffect} from './effectApply';
import {NO_LOCKS} from './trackLock';

const entry = (id: string) => EFFECT_ENTRIES.find(item => item.id === id)!;
const clipOf = (doc: SequenceDocument, id: string) => doc.clips.find(c => c.id === id)!;
function run(doc: SequenceDocument, selected: string[], id: string, locks = NO_LOCKS) {
  const plan = planEffect(doc, selected, entry(id), locks);
  if (!plan.ok) return {plan, after: undefined};
  // 実際の核を通す（命令が受理される形かまで確かめる）
  return {plan, after: applySequenceCommand(doc, plan.command as never)};
}
const withImage = (): SequenceDocument => {
  const doc = fixture();
  doc.assets.push({id: 'pic', kind: 'image', file: `.harness/assets/${'a'.repeat(64)}.png`, name: 'a.png', fingerprint: 'a'.repeat(64), streams: []} as never);
  const image: SequenceClip = {id: 'image', name: '画像', trackId: 'v2', startFrame: 300, durationFrames: 60, clock: {offset: r(0), rate: r(1), duration: r(60)}, content: {kind: 'image', assetId: 'pic'}};
  doc.clips.push(image);
  return doc;
};

describe('planEffect', () => {
  it('選択が無ければ理由つきで無効', () => {
    const plan = planEffect(fixture(), [], entry('blur'), NO_LOCKS);
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('クリップを選ぶ')});
  });
  it('映像の色の調整は colorGrade へ +20', () => {
    const {after} = run(fixture(), ['video'], 'color-brightness');
    expect(clipOf(after!, 'video').visual?.colorGrade?.brightness).toBe(20);
  });
  it('画像の色の調整は look.grade へ', () => {
    const {after} = run(withImage(), ['image'], 'color-saturation');
    expect(clipOf(after!, 'image').visual?.look?.grade?.saturation).toBe(20);
  });
  it('貼り付け済み画像の明るさを足しても別の基本補正を作らない',()=>{
    const doc=withImage(),curves={red:[{x:0,y:0},{x:100,y:80}]};
    clipOf(doc,'image').visual={layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],
      colorGrade:{...DEFAULT_COLOR_GRADE,brightness:15,contrast:8,curves},look:{blur:2}};
    const {after}=run(doc,['image'],'color-brightness');
    expect(clipOf(after!,'image').visual).toMatchObject({colorGrade:{brightness:35,contrast:8,curves}});
    expect(clipOf(after!,'image').visual?.look).toEqual({blur:2});
  });
  it('ぼかし・左右反転は画像だけ。映像には理由を出す', () => {
    const doc = withImage();
    expect(clipOf(run(doc, ['image'], 'blur').after!, 'image').visual?.look?.blur).toBe(8);
    expect(clipOf(run(doc, ['image'], 'flip-x').after!, 'image').visual?.look?.flipX).toBe(true);
    const refused = run(doc, ['video'], 'blur').plan;
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.reason).toContain('画像');
  });
  it('動き・登場・退場は映像へ、字幕の動きは content 側へ', () => {
    expect(clipOf(run(fixture(), ['video'], 'motion-zoomIn').after!, 'video').visual?.motion).toEqual({preset: 'zoomIn'});
    expect(clipOf(run(fixture(), ['video'], 'enter-pop').after!, 'video').visual?.enter).toEqual({kind: 'pop', frames: 8});
    expect(clipOf(run(fixture(), ['video'], 'exit-fade').after!, 'video').visual?.exit).toEqual({kind: 'fade', frames: 8});
    const telop = clipOf(run(fixture(), ['telop'], 'motion-panLeft').after!, 'telop').content;
    expect(telop.kind === 'telop' && telop.data.motion).toEqual({preset: 'panLeft'});
  });
  it('位置キーフレームのある映像には動きを付けない', () => {
    const doc = fixture();
    clipOf(doc, 'video').visual = {layout: {position: {x: 0, y: 0}, scale: 1, rotation: 0} as never, opacity: 1, keyframes: [{frame: r(0), value: {opacity: 1}}]};
    const plan = planEffect(doc, ['video'], entry('motion-zoomIn'), NO_LOCKS);
    expect(plan.ok).toBe(false);
  });
  it('音の効果を映像へは付けられない（理由つき）。音には付く', () => {
    const plan = planEffect(fixture(), ['video'], entry('audio-fade-in'), NO_LOCKS);
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('音のクリップ')});
    const {after} = run(fixture(), ['audio'], 'audio-fade-in');
    const audio = clipOf(after!, 'audio').content;
    expect(audio.kind === 'audio' && audio.settings.fadeInFrames).toBe(30);
  });
  it('フェードは反対側と合わせてクリップを超えない', () => {
    const doc = fixture(), music = clipOf(doc, 'music');
    if (music.content.kind === 'audio') music.content.settings.fadeOutFrames = 350;
    const plan = planEffect(doc, ['music'], entry('audio-fade-in'), NO_LOCKS);
    expect(plan.ok).toBe(true);
    const content = plan.ok ? (applySequenceCommand(doc, plan.command as never).clips.find(c => c.id === 'music')!.content) : null;
    expect(content?.kind === 'audio' && content.settings.fadeInFrames).toBe(10);
  });
  it('文字の動きは字幕へ。映像には付けない', () => {
    const doc = fixture(), telopClip = clipOf(doc, 'telop');
    if (telopClip.content.kind === 'telop') telopClip.content.appearance = DEFAULT_TEXT_APPEARANCE;
    const {after} = run(doc, ['telop'], 'text-fadeOnly');
    const telop = clipOf(after!, 'telop').content;
    expect(telop.kind === 'telop' && telop.data.animation).toBe('fadeOnly');
    expect(planEffect(fixture(), ['video'], entry('text-fadeOnly'), NO_LOCKS).ok).toBe(false);
  });
  it('スタイルの部品が対応しない動きは理由つきで断る', () => {
    const plan = planEffect(fixture(), ['telop'], entry('text-fadeOnly'), NO_LOCKS);
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('対応していません')});
  });
  it('複数選択は 1 つの batch。1 つでも付けられない物が混ざれば全体を断る', () => {
    const doc = fixture();
    const ok = planEffect(doc, ['video', 'telop'], entry('enter-fade'), NO_LOCKS);
    expect(ok.ok && ok.command.type).toBe('batch');
    expect(planEffect(doc, ['video', 'audio'], entry('enter-fade'), NO_LOCKS).ok).toBe(false);
  });
  it('まとめクリップはドラッグ先が1本でも対象の映像と画像へ付け、ロック中は入力を保つ', () => {
    const doc=withImage();
    for(const id of ['video','audio','image'])clipOf(doc,id).editGroupId='compound:take';
    const {after,plan}=run(doc,['video'],'color-brightness');
    expect(plan.ok&&plan.command.type).toBe('batch');
    expect(clipOf(after!,'video').visual?.colorGrade?.brightness).toBe(20);
    expect(clipOf(after!,'image').visual?.look?.grade?.brightness).toBe(20);
    expect(clipOf(after!,'audio')).toEqual(clipOf(doc,'audio'));
    expect(run(doc,['video'],'color-brightness',new Set(['a1'])).plan).toMatchObject({ok:false,reason:expect.stringContaining('ロック')});
  });
  it('ロック中の段のクリップには付けない', () => {
    const plan = planEffect(fixture(), ['video'], entry('enter-fade'), new Set(['v1']));
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('ロック')});
  });
  it('元の文書は書き換えない', () => {
    const doc = fixture(), before = structuredClone(doc);
    planEffect(doc, ['video'], entry('color-contrast'), NO_LOCKS);
    expect(doc).toEqual(before);
  });
});

describe('planEffect: 切り替え', () => {
  it('選んだクリップの終わりのつなぎ目へ、重ねる切り替えを付ける', () => {
    const doc = twoClipDocument();
    const {plan, after} = run(doc, ['c1'], 'transition-slideLeft');
    expect(plan.ok && plan.command.type).toBe('set-transition');
    expect(after!.transitions).toHaveLength(1);
    expect(after!.transitions[0]).toMatchObject({kind: 'slideLeft', outClipId: 'c1', inClipId: 'c2', durationFrames: 15});
  });
  it('単色フェードは set-scene-fades', () => {
    const {plan, after} = run(twoClipDocument(), ['c1'], 'transition-fadeBlack');
    expect(plan.ok && plan.command.type).toBe('set-scene-fades');
    expect(after!.clips.some(c => c.content.kind === 'scene-fade')).toBe(true);
  });
  it('重なりがある所へ単色を付けると batch で置き換える', () => {
    const doc = twoClipDocument({transition: {kind: 'crossfade', durationFrames: 10}});
    const {plan, after} = run(doc, ['c1'], 'transition-fadeWhite');
    expect(plan.ok && plan.command.type).toBe('batch');
    expect(after!.transitions).toHaveLength(0);
  });
  it('最後のクリップには付けられない（理由つき）', () => {
    const plan = planEffect(twoClipDocument(), ['c2'], entry('transition-crossfade'), NO_LOCKS);
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('つなぎ目がありません')});
  });
  it('元素材の余白が無ければ理由を出す', () => {
    const plan = planEffect(twoClipDocument({handles: {outHandle: 0, inHandle: 0}}), ['c1'], entry('transition-crossfade'), NO_LOCKS);
    expect(plan.ok).toBe(false);
  });
  it('速度を設定した案件には重ねる切り替えを付けない', () => {
    const plan = planEffect(twoClipDocument({speedRegistered: true}), ['c1'], entry('transition-crossfade'), NO_LOCKS);
    expect(plan).toEqual({ok: false, reason: expect.stringContaining('速度')});
  });
  it('複数選択・映像以外は断る', () => {
    expect(planEffect(twoClipDocument(), ['c1', 'c2'], entry('transition-crossfade'), NO_LOCKS).ok).toBe(false);
    expect(planEffect(fixture(), ['audio'], entry('transition-crossfade'), NO_LOCKS).ok).toBe(false);
  });
  it('ロック中の段には付けない', () => {
    expect(planEffect(twoClipDocument(), ['c1'], entry('transition-crossfade'), new Set(['t1'])).ok).toBe(false);
  });
});
