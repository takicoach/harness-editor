import {expect,it} from 'vitest';
import {colorName,plainString,thicknessWord} from './plainWords';

it('names common caption colours in plain Japanese',()=>{
  expect(['#ffffff','#000000','#ffdc00','#ff0000','#1e5bff','#2fbf4a','#808080','#ff8a00','#ff7ab8','#8a2be2','#5ad1ff','#6b3a1e','#ffffff80'].map(colorName))
    .toEqual(['白','黒','黄色','赤','青','緑','灰色','オレンジ','ピンク','紫','水色','茶色','白']);
});
it('turns a width (ratio of the frame height) into thin / normal / thick',()=>{
  expect([2/1080,4/1080,8/1080].map(thicknessWord)).toEqual(['細い','ふつう','太い']);
});
it('joins parts and puts the numbers in parentheses for plain text',()=>{
  expect(plainString({parts:[{text:'黒・太い',swatch:'#000000'},{text:'白・細い',swatch:'#ffffff'}],detail:'#000000 6px / #ffffff 2px'})).toBe('黒・太い / 白・細い（#000000 6px / #ffffff 2px）');
});
