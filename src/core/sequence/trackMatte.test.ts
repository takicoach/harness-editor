import { expect, it } from 'vitest';
import { DEFAULT_MAIN_LAYOUT } from '../mainLayout';
import { applySequenceCommand } from './commands';
import { fixture } from './fixtures';
import { DEFAULT_COLOR_GRADE } from '../colorGrade';
import type { ClipVisual, SequenceClip } from './model';
import { isTrackMatteSource, luminanceToAlpha } from './trackMatte';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';

it('records the track by stable ID and clears a removed source in the same edit', () => {
  const document = fixture();
  document.clips = document.clips.filter(clip => clip.trackId !== 'v2');
  const clip = document.clips.find(item => item.id === 'video')!;
  clip.visual = { layout: DEFAULT_MAIN_LAYOUT, opacity: 1, keyframes: [], trackMatte: { trackId: 'v2', mode: 'luma' } };
  expect(parseSequence(serializeSequence(document)).clips.find(item => item.id === clip.id)?.visual?.trackMatte).toEqual({ trackId: 'v2', mode: 'luma' });
  const next = applySequenceCommand(document, { type: 'remove-track', trackId: 'v2' });
  expect(next.clips.find(item => item.id === clip.id)?.visual?.trackMatte).toBeUndefined();
  expect(clip.visual.trackMatte?.trackId).toBe('v2');
  for (const trackId of ['v1', 'a1', 'missing']) {
    const bad = structuredClone(document);
    bad.clips.find(item=>item.id===clip.id)!.visual!.trackMatte!.trackId=trackId;
    expect(() => validateSequenceDocument(bad)).toThrow(/トラックマット/);
  }
});

it('uses the source brightness multiplied by its alpha', () => {
  const rgba=new Uint8ClampedArray([255,255,255,96, 255,0,0,255, 0,0,0,255, 255,255,255,0]);
  luminanceToAlpha(rgba);
  expect([rgba[3],rgba[7],rgba[11],rgba[15]]).toEqual([96,54,0,0]);
});

it('keeps a still with only saturation -100 as a matte source, but not other grades', () => {
  const image: SequenceClip = { ...fixture().clips[0]!, content: { kind: 'image', assetId: 'still', style: 'plain' } };
  const accepts = (look: ClipVisual['look'], legacyImage = false) => isTrackMatteSource({
    ...image, visual: { layout: DEFAULT_MAIN_LAYOUT, opacity: 1, keyframes: [], look },
  }, legacyImage);
  const grade = { ...DEFAULT_COLOR_GRADE, saturation: -100 };
  expect(accepts({ grade })).toBe(true);
  expect(accepts({ grade: { ...grade, brightness: 10 } })).toBe(false);
  expect(accepts({ grade: { ...grade, saturation: -50 } })).toBe(false);
  expect(accepts({ grade, edge: { width: 3, color: '#fff' } })).toBe(false);
  expect(accepts({ grade }, true)).toBe(false);
});

it('reads the graded pixels when a plain still with basic controls and a curve supplies the matte',()=>{
  const clip:SequenceClip={...fixture().clips[0]!,content:{kind:'image',assetId:'still',style:'plain'},
    visual:{layout:DEFAULT_MAIN_LAYOUT,opacity:1,keyframes:[],look:{grade:{...DEFAULT_COLOR_GRADE,brightness:20}},
      colorGrade:{...DEFAULT_COLOR_GRADE,curves:{luma:[{x:0,y:0},{x:50,y:25},{x:100,y:100}]}}}};
  expect(isTrackMatteSource(clip,false)).toBe(true);
  expect(isTrackMatteSource(clip,true)).toBe(false);
});
