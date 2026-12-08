import {expect,it} from 'vitest';
import {colorDistance,crossCheckColor,dominantColors} from './pixelColors';
import {captionImage} from './testImages';

it('finds the glyph colour inside the text box and the outline ring around it',()=>{
  const {image,textBox}=captionImage();
  expect(dominantColors(image,textBox)[0]).toMatchObject({color:'#ffdc00',share:1});
  const ring=dominantColors(image,{x:textBox.x-3,y:textBox.y-3,width:textBox.width+6,height:textBox.height+6});
  expect(ring.map(c=>c.color)).toEqual(['#ffdc00','#ffffff']);
});
it('replaces an AI colour that is far from the pixels and keeps a close one',()=>{
  const {image,textBox}=captionImage(),clusters=[dominantColors(image,textBox),dominantColors(image,textBox)];
  expect(crossCheckColor('#ffffff',clusters)).toMatchObject({color:'#ffdc00',source:'pixels',frames:2});
  expect(crossCheckColor('#fadc08',clusters)).toMatchObject({color:'#fadc08',source:'ai'});
  // 半透明の色の画素は背景と混ざっている。AI の色をそのまま残し、混ざっている事を返す。
  expect(crossCheckColor('#0000ff80',clusters)).toMatchObject({color:'#0000ff80',source:'ai',translucent:true});
  expect(crossCheckColor('#ffffffff',clusters)).toMatchObject({color:'#ffdc00ff',source:'pixels'});
  expect(crossCheckColor('#ffffff',[])).toMatchObject({color:'#ffffff',source:'ai',frames:0});
  expect(colorDistance('#000000','#ffffff')).toBeCloseTo(441.67,1);
});
