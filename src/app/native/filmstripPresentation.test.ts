import {expect,it} from 'vitest';
import type {SequenceDocument} from '../../core/sequence/model';
import {rational as r} from '../../core/sequence/time';
import {filmstripPresentation,type NativeFilmstripInput} from './filmstripPresentation';

function fixture():NativeFilmstripInput{
 const document:SequenceDocument={schemaVersion:2,id:'doc',name:'映像',revision:0,fps:r(30),resolution:{width:320,height:180},sequenceEndFrame:600,background:'#000',tracks:[],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},
  assets:[{id:'source',kind:'media',file:'public/source.mp4',name:'原本',fingerprint:'a'.repeat(64),streams:[{index:1,kind:'video',duration:r(100),frameRate:r(30000,1001),codec:'h264'}]}],
  clips:[{id:'occurrence-a',name:'映像',trackId:'v',startFrame:100,durationFrames:300,clock:{offset:r(0),rate:r(1),duration:r(300)},content:{kind:'video',assetId:'source',streamIndex:1,sourceIn:r(5),rate:r(1)}}]};
 return {document,projectId:'project a',clip:document.clips[0]!,sourceOffsetFrames:0,displayStartFrame:100,displayDuration:300,pixelsPerFrame:2,scrollLeft:200,viewportWidth:292,labelWidth:132};
}
function good(input=fixture()){const result=filmstripPresentation(input);expect(result.ok).toBe(true);if(!result.ok)throw Error(result.reason);return result;}
it('asks for exact rational source times of the explicit stream (no URL, no rounding to frames)',()=>{
 const view=good();expect(view.source).toEqual({assetId:'source',streamIndex:1,fingerprint:'a'.repeat(64)});
 expect(view.cells.map(c=>c.time)).toEqual([r(17,3),r(7)]);expect(view.cells.map(c=>c.sourceSeconds)).toEqual([5+20/30,7]);
});
it.each([[2,1,r(5*30+2*110,30)],[1,2,r(5*60+110,60)]])('speed %s/%s: source time follows the use\'s rate across an inserted display gap',(num,den,time)=>{
 const p=fixture();if(p.clip.content.kind!=='video')throw Error();p.clip.content.rate=r(num,den);p.sourceOffsetFrames=90;p.displayStartFrame=250;p.scrollLeft=500;
 expect(good(p).cells[0]!.time).toEqual(time);
});
it('keeps repeated uses of one asset distinct',()=>{
 const a=fixture(),b=structuredClone(a);b.clip.id='occurrence-b';if(b.clip.content.kind!=='video')throw Error();b.clip.content.sourceIn=r(30);
 expect(good(a).ownerKey).not.toBe(good(b).ownerKey);expect(good(b).source).toEqual(good(a).source);expect(good(b).cells[0]!.sourceSeconds).toBeCloseTo(30+20/30);
});
it('bounds visible cells and clips their local geometry instead of sampling offscreen media',()=>{
 const p=fixture();p.pixelsPerFrame=100;p.displayStartFrame=0;p.scrollLeft=15000;p.viewportWidth=10132;
 const view=good(p);expect(view.cells).toHaveLength(24);expect(view.cells[0]!.left).toBe(15000);expect(view.cells.at(-1)!.left+view.cells.at(-1)!.width).toBe(25000);
 p.scrollLeft=40000;expect(good(p).cells).toEqual([]);p.viewportWidth=132;expect(good(p).cells).toEqual([]);
});
it('selects one of several video streams explicitly instead of refusing the asset',()=>{
 const p=fixture();p.document.assets[0]!.streams.push({...p.document.assets[0]!.streams[0]!,index:2});
 expect(good(p).source.streamIndex).toBe(1);
});
it('rejects a missing source or stream and invalid mapping without using another occurrence',()=>{
 const p=fixture();p.document.assets=[];expect(filmstripPresentation(p)).toEqual({ok:false,reason:'missing-source'});
 const q=fixture();if(q.clip.content.kind!=='video')throw Error();q.clip.content.streamIndex=9;expect(filmstripPresentation(q)).toEqual({ok:false,reason:'missing-source'});
 const v=fixture();v.sourceOffsetFrames=.5;expect(filmstripPresentation(v)).toEqual({ok:false,reason:'invalid-time'});
});
it('past the source end still asks (the server holds the last frame), and does not mutate the saved document',()=>{
 const p=fixture();if(p.clip.content.kind!=='video')throw Error();p.clip.content.sourceIn=r(99);const saved=JSON.stringify(p.document);
 expect(good(p).cells).toHaveLength(2);expect(good(p).cells[1]!.sourceSeconds).toBeGreaterThan(100);expect(JSON.stringify(p.document)).toBe(saved);
});
it('shortens the visible right edge by 72px when the labels are 204px wide (the optional layouts)',()=>{
 const p=fixture();p.displayStartFrame=0;p.displayDuration=5000;p.pixelsPerFrame=1;p.scrollLeft=0;p.viewportWidth=1204;
 const right=(i:ReturnType<typeof good>)=>i.cells.at(-1)!.left+i.cells.at(-1)!.width;
 expect(right(good({...p,labelWidth:132}))).toBeCloseTo(1072);
 expect(right(good({...p,labelWidth:204}))).toBeCloseTo(1000);
 expect(good({...p,viewportWidth:204,labelWidth:204}).cells).toEqual([]);
});
