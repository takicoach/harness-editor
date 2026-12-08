import {expect,it} from 'vitest';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {fixture} from './fixtures';
import {reframeDocument} from './reframe';
import {rational} from './time';
import {parseSequence,serializeSequence} from './validate';

it.each([['9:16',1080,1920],['1:1',1080,1080],['4:5',1080,1350]] as const)(
  'creates an independent %s edit with centered media and repositioned subtitles', (ratio,width,height)=>{
  const source=fixture(),before=serializeSequence(source);
  const {document,warnings}=reframeDocument(source,'portrait-copy',ratio);
  expect(document).toMatchObject({id:'portrait-copy',name:'portrait-copy',revision:0,resolution:{width,height},sequenceFormatFixed:true});
  expect(document.clips.find(clip=>clip.content.kind==='video')?.visual)
    .toMatchObject({frameFill:true,layout:{position:{x:0,y:0},scale:1}});
  expect(document.clips.find(clip=>clip.content.kind==='telop')?.visual?.layout.position.x).toBe(0);
  expect(warnings).toBeInstanceOf(Array);
  expect(parseSequence(serializeSequence(document))).toEqual(document);
  expect(serializeSequence(source)).toBe(before);
});


it('preserves the scale and placement of inset video and image clips',()=>{
  const source=fixture(), video=source.clips[0]!;
  video.visual={layout:{...DEFAULT_MAIN_LAYOUT,scale:.4,position:{x:.25,y:-.3}},opacity:1,keyframes:[]};
  source.assets.push({id:'still',kind:'image',file:'public/still.png',name:'静止画',fingerprint:'still',streams:[]});
  source.tracks.push({id:'v3',kind:'visual',name:'画像',enabled:true});
  source.clips.push({id:'still',trackId:'v3',name:'小さな写真',startFrame:0,durationFrames:300,clock:structuredClone(video.clock),
    content:{kind:'image',assetId:'still',style:'photo'},
    visual:{layout:{...DEFAULT_MAIN_LAYOUT,scale:.35,position:{x:-.4,y:.3}},opacity:1,keyframes:[]}});
  const before=serializeSequence(source);
  for(const ratio of ['9:16','1:1','4:5'] as const){
    const {document,warnings}=reframeDocument(source,'portrait-copy',ratio);
    expect(document.clips.at(0)).toEqual(video);
    expect(document.clips.at(-1)).toEqual(source.clips.at(-1));
    expect(warnings.join(' ')).not.toContain('小さな写真');
  }
  expect(serializeSequence(source)).toBe(before);
});

it('preserves a scale animation with a reduced keyframe and reports when a previous cover is removed',()=>{
  const source=fixture(), video=source.clips[0]!;
  video.visual={layout:structuredClone(DEFAULT_MAIN_LAYOUT),opacity:1,frameFill:true,keyframes:[],
    propertyKeyframes:{scale:[{frame:rational(0),value:{scale:1}},{frame:rational(50),value:{scale:.5}}]}};
  const {document,warnings}=reframeDocument(source,'portrait-copy','9:16');
  expect(document.clips[0]?.visual?.frameFill).toBeUndefined();
  expect(document.clips[0]?.visual?.propertyKeyframes).toEqual(video.visual.propertyKeyframes);
  expect(warnings).toContain('「映像」は小さい配置を保つため、画面いっぱいの切り出しを解除しました。');
  expect(source.clips[0]?.visual?.frameFill).toBe(true);
});

it('動き方（カスタム・キー）で 100% より小さくなる素材は、小さい配置を保ち、画面いっぱいの切り出しにしない',()=>{
  for(const motion of [
    {preset:'custom',to:{scale:.5}} as const,
    {preset:'custom',from:{scale:.4}} as const,
    {preset:'keyframes',keys:[{t:0},{t:1,scale:.5}]} as const,
  ]){
    const source=fixture(), video=source.clips[0]!;
    video.visual={layout:{...DEFAULT_MAIN_LAYOUT,scale:1,position:{x:.2,y:-.1}},opacity:1,keyframes:[],motion:structuredClone(motion) as never};
    const {document}=reframeDocument(source,'portrait-copy','9:16');
    expect(document.clips[0]!.visual,JSON.stringify(motion)).toEqual(video.visual);
  }
});

it('動き方が拡大だけ（ズームイン・100% 以上）の素材は、これまでどおり画面いっぱいの切り出しにする',()=>{
  const source=fixture(), video=source.clips[0]!;
  video.visual={layout:{...DEFAULT_MAIN_LAYOUT,scale:1,position:{x:0,y:0}},opacity:1,keyframes:[],motion:{preset:'zoomIn',intensity:.5}};
  const {document}=reframeDocument(source,'portrait-copy','9:16');
  expect(document.clips[0]!.visual).toMatchObject({frameFill:true,motion:{preset:'zoomIn'}});
});
