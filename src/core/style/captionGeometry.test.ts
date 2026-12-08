import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {FONT_CATEGORIES} from '../../shared/referenceStyle';
import {bottomRatioForLayoutY,cropLengthToFrameRatio,cropYToFrameRatio,fontForCategory,fontSizeForGlyphRatio,layoutYForBottomRatio,lengthForRatio,recordedCaptionStyle} from './captionGeometry';
import {DEFAULT_TEXT_APPEARANCE} from '../sequence/model';

const hd={width:1920,height:1080},metrics={fontSize:64,lineHeight:1.4,padY:8,scale:1};
it('mirrors the bottom margin NativeText renders (this feature does not change rendering)',()=>{
  const source=readFileSync(new URL('../../preview/native/NativeText.tsx',import.meta.url),'utf8');
  expect(source).toContain('width > height ? 100/1080 : 200/1920');
});
it('converts crop pixels to full-frame height ratios',()=>{
  const image={width:640,height:144},crop={top:0.6,height:0.4};
  expect(cropYToFrameRatio(114,image,crop)).toBeCloseTo(0.91667,4);
  expect(cropLengthToFrameRatio(30,image,crop)).toBeCloseTo(0.08333,4);
});
it('converts ratios to project pixels, dividing out the clip scale',()=>{
  expect(fontSizeForGlyphRatio(0.05,hd,1)).toBe(60);
  expect(fontSizeForGlyphRatio(0.05,hd,2)).toBe(30);
  expect(lengthForRatio(0.004,hd,1)).toBe(4.3);
  expect(lengthForRatio(-0.002,hd,1)).toBe(-2.2);
});
it('places the glyph bottom at the measured height and inverts exactly',()=>{
  const y=layoutYForBottomRatio(0.1,hd,metrics);
  expect(y).toBeCloseTo((100-(108-24))*2/1080,6);
  expect(bottomRatioForLayoutY(y,hd,metrics)).toBeCloseTo(0.1,6);
  expect(layoutYForBottomRatio(0.1,{width:1080,height:1920},metrics)).toBeCloseTo((200-(192-24))*2/1920,6);
});
it('scales about the frame centre like sceneRenderer (the placement layer fills the frame)',()=>{
  const source=readFileSync(new URL('../../preview/native/sceneRenderer.tsx',import.meta.url),'utf8');
  expect(source).toContain("const fill: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%' };");
  // 拡大 2 倍: 字の下端は中心から (540-100-24)*2=832px 下。下から 108px に置くには 400px 上げる。
  const scaled={...metrics,scale:2},y=layoutYForBottomRatio(0.1,hd,scaled);
  expect(y).toBeCloseTo(-400*2/1080,6);
  expect(bottomRatioForLayoutY(y,hd,scaled)).toBeCloseTo(0.1,6);
});
it('maps every font category to a bundled font without new font files',()=>{
  for(const category of FONT_CATEGORIES){const font=fontForCategory(category);expect(font.group).toBe('bundled');expect(font.file).not.toBeNull();}
});
it('reads the recorded caption values as ratios (diagnostic input)',()=>{
  const recorded=recordedCaptionStyle(hd,{...DEFAULT_TEXT_APPEARANCE,outlines:[{width:4,color:'#000000'}]},{position:{y:0},scale:1});
  expect(recorded.glyphHeightRatio).toBeCloseTo(64*0.9/1080,6);
  expect(recorded.outlines).toEqual([{color:'#000000',widthRatio:4/1080}]);
  expect(recorded.bottomRatio).toBeCloseTo((100+8+(1.4-0.9)*64/2)/1080,6);
});
it('does not clamp the layer position, so a top caption keeps its measured height; a limit returns null when out of reach',()=>{
  const y=layoutYForBottomRatio(0.85,hd,metrics)!;
  expect(y).toBeCloseTo((540-(540-100-24)-0.85*1080)*2/1080,6);
  expect(bottomRatioForLayoutY(y,hd,metrics)).toBeCloseTo(0.85,6);
  expect(layoutYForBottomRatio(0.85,hd,metrics,1.5)).toBeCloseTo(y,6);
  expect(layoutYForBottomRatio(0.85,hd,metrics,1)).toBeNull();
});
it('follows the text box anchor (single line): centre and top anchors start from the frame centre',()=>{
  const block=1.4*64+16,below=8+(1.4-0.9)*64/2;
  expect(bottomRatioForLayoutY(0,hd,{...metrics,anchor:'center'})).toBeCloseTo((540-(block/2-below))/1080,6);
  expect(bottomRatioForLayoutY(0,hd,{...metrics,anchor:'top'})).toBeCloseTo((540-(block-below))/1080,6);
  const y=layoutYForBottomRatio(0.2,hd,{...metrics,anchor:'center'});
  expect(bottomRatioForLayoutY(y,hd,{...metrics,anchor:'center'})).toBeCloseTo(0.2,6);
});
