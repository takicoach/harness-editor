/** 試験専用: 字幕の見本のコマ（rgb24）。 */
import type {PixelRect,RgbImage} from './pixelColors';
export function blankImage(width:number,height:number,rgb:[number,number,number]):RgbImage{
  const data=new Uint8Array(width*height*3);for(let i=0;i<width*height;i++)data.set(rgb,i*3);return {width,height,data};
}
export function fillRect(image:RgbImage,rect:PixelRect,rgb:[number,number,number]):RgbImage{
  for(let y=rect.y;y<rect.y+rect.height;y++)for(let x=rect.x;x<rect.x+rect.width;x++)image.data.set(rgb,(y*image.width+x)*3);return image;
}
/** 640×144（360 の画面の下 40%）: 灰色の背景・黒い帯・白い縁取り 3px・黄色の字の塊。 */
export function captionImage():{image:RgbImage;textBox:PixelRect}{
  const image=blankImage(640,144,[110,110,110]);
  fillRect(image,{x:140,y:70,width:360,height:60},[0,0,0]);
  fillRect(image,{x:167,y:81,width:306,height:36},[255,255,255]);
  fillRect(image,{x:170,y:84,width:300,height:30},[255,220,0]);
  return {image,textBox:{x:170,y:84,width:300,height:30}};
}
