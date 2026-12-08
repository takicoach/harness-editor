/** 試験専用: 灰色の画面の下に黒い帯と黄色の字の塊がある 12 秒の動画。声は 2 秒ごとに 1 秒鳴る。 */
import {execFileSync} from 'node:child_process';
import {resolveFfmpegBin} from '../resolveFfmpeg';
export function makeReferenceVideo(path:string):string{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error('ffmpeg が要ります');
  execFileSync(ffmpeg.bin,['-v','error','-f','lavfi','-i','color=c=0x6e6e6e:s=640x360:r=30:d=12','-f','lavfi','-i',"aevalsrc='0.3*sin(2*PI*330*t)*lt(mod(t\\,2)\\,1)':s=48000:d=12",
    '-vf','drawbox=x=140:y=286:w=360:h=60:color=black:t=fill,drawbox=x=170:y=300:w=300:h=30:color=yellow:t=fill','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','-y',path]);
  return path;
}
