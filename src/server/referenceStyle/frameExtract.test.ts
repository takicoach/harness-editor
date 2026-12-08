import {afterAll,beforeAll,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveFfmpegBin,resolveFfprobeBin} from '../resolveFfmpeg';
import {extractCropFrame,jpegSize,lastVideoFrameSeconds} from './frameExtract';
import {makeReferenceVideo} from './testVideo';

let root='',ffmpeg='',plain='',rotated='';
beforeAll(()=>{
  root=mkdtempSync(join(tmpdir(),'style-frame-'));const r=resolveFfmpegBin();if(!r.ok)throw new Error('ffmpeg が要ります');ffmpeg=r.bin;
  plain=makeReferenceVideo(join(root,'plain.mp4'));rotated=join(root,'rotated.mp4');
  // スマホの縦動画と同じ形: 符号化は 640x360 のまま、表示の回転（displaymatrix）だけ 90 度。ffmpeg は自動で回して 360x640 として読む。
  execFileSync(ffmpeg,['-v','error','-display_rotation','90','-i',plain,'-c','copy','-y',rotated]);
},30_000);
afterAll(()=>rmSync(root,{recursive:true,force:true}));
const signal=new AbortController().signal,crop={top:0.6,height:0.4};

it('reads the size of the frame ffmpeg actually wrote',async()=>{
  const out={jpg:join(root,'a.jpg'),rgb:join(root,'a.rgb')};
  expect(await extractCropFrame(ffmpeg,plain,1,crop,out,signal)).toEqual({width:640,height:144});
  expect(jpegSize(readFileSync(out.jpg))).toEqual({width:640,height:144});
  expect(statSync(out.rgb).size).toBe(640*144*3);
});
it('uses the displayed (rotated) size for a portrait phone video, not the coded width',async()=>{
  const out={jpg:join(root,'b.jpg'),rgb:join(root,'b.rgb')};
  // 表示は 360x640。字幕のあたり（下 40%）は 360x256。
  expect(await extractCropFrame(ffmpeg,rotated,1,crop,out,signal)).toEqual({width:360,height:256});
  expect(statSync(out.rgb).size).toBe(360*256*3);
});
it('refuses a file that is not a JPEG frame',()=>{
  expect(jpegSize(Buffer.from('not a jpeg'))).toBeNull();
});
it('finds the last real video frame from the tail packets (1 s at 10 fps ends at 0.9 s)',async()=>{
  const r=resolveFfprobeBin();if(!r.ok)throw new Error('ffprobe が要ります');
  const clip=join(root,'short10.mp4');
  execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=c=gray:s=320x180:r=10:d=1','-f','lavfi','-i','sine=d=1.5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-y',clip]);
  expect(await lastVideoFrameSeconds(r.bin,clip,1,signal)).toBeCloseTo(0.9,3);
  expect(await lastVideoFrameSeconds(r.bin,join(root,'missing.mp4'),1,signal)).toBeNull();
});
