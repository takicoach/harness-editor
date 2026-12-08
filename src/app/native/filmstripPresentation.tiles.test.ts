import {expect,it} from 'vitest';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {filmstripPresentation,type NativeFilmstripInput} from './filmstripPresentation';

// タイムラインを滑らかにする 段階 1-5: タイムラインのコマ絵はタイル（timelineTiles.ts）ごとに並べ、送っても見えているセルの時刻は変わらない。
function fixture(duration=18000):NativeFilmstripInput{
 const document:SequenceDocument={schemaVersion:2,id:'doc',name:'映像',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:duration,background:'#000',tracks:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
  assets:[{id:'source',kind:'media',file:'public/source.mp4',name:'原本',fingerprint:'a'.repeat(64),streams:[{index:1,kind:'video',duration:r(600),frameRate:r(30),codec:'h264'}]}],
  clips:[{id:'c',name:'映像',trackId:'v',startFrame:0,durationFrames:duration,clock:{offset:r(0),rate:r(1),duration:r(duration)},content:{kind:'video',assetId:'source',streamIndex:1,sourceIn:r(0),rate:r(1)}}]};
 return {document,projectId:'p',clip:document.clips[0]!,sourceOffsetFrames:0,displayStartFrame:0,displayDuration:duration,pixelsPerFrame:8,scrollLeft:28600,viewportWidth:1600,labelWidth:132,tiled:true};
}
const cells=(input:NativeFilmstripInput)=>{const view=filmstripPresentation(input);if(!view.ok)throw Error(view.reason);return view.cells;};

it('lays 80px cells on whole tiles anchored to the clip start; scrolling inside the same tiles keeps every cell',()=>{
 const a=cells(fixture());
 // 89〜93 番のタイル（40 コマ＝320px）に 4 枚ずつ
 expect(a).toHaveLength(20);expect(a[0]).toMatchObject({left:28480,width:80});expect(a.at(-1)!.left+a.at(-1)!.width).toBe(30080);
 expect(a[0]!.time).toEqual(r(3565,30));
 expect(cells({...fixture(),scrollLeft:28610})).toEqual(a);
 // 2 枚ぶん右へ送ると、重なるタイルのセルは同じ時刻のまま
 const b=cells({...fixture(),scrollLeft:29240}),kept=new Set(b.map(cell=>`${cell.left}:${cell.time.num}/${cell.time.den}`));
 expect(a.filter(cell=>kept.has(`${cell.left}:${cell.time.num}/${cell.time.den}`))).toHaveLength(12);
});

it('the last tile is cut at the clip end; a clip inside one tile keeps the old placement',()=>{
 const tail=cells({...fixture(100),scrollLeft:0});
 expect(tail.map(cell=>[cell.left,cell.width])).toEqual([[0,80],[80,80],[160,80],[240,80],[320,80],[400,80],[480,80],[560,80],[640,80],[720,80]]);
 const short=cells({...fixture(20),scrollLeft:0,pixelsPerFrame:2});
 expect(short.map(cell=>[cell.left,cell.width])).toEqual([[0,40]]);expect(short[0]!.time).toEqual(r(10,30));
 // 90px のクリップ: 前と同じく 2 つ（切り上げ）
 const legacy=filmstripPresentation({...fixture(45),scrollLeft:0,pixelsPerFrame:2,tiled:false}),tiled=cells({...fixture(45),scrollLeft:0,pixelsPerFrame:2});
 if(!legacy.ok)throw Error();expect(tiled).toEqual(legacy.cells);expect(tiled).toHaveLength(2);
});

it('is not capped at one request (24 cells) when the drawn range is wide; the loader splits the request',()=>{
 expect(cells({...fixture(),scrollLeft:0,viewportWidth:3200}).length).toBeGreaterThan(24);
 expect(cells({...fixture(),viewportWidth:132})).toEqual([]);
});
