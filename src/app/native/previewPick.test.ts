import {expect,it} from 'vitest';
import {compositionPoint,isBackdropClip,pickCandidates} from './previewPick';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';
import type {PreviewHitDisplaySnapshot} from '../../preview/native/hitMeasurement';
import type {RenderedSceneGeometry} from '../../preview/native/renderGeometry';
import {rational as r} from '../../core/sequence/time';
import {DEFAULT_MAIN_LAYOUT} from '../../core/mainLayout';

const at=(id:string,trackId:string,content:SequenceClip['content'],layout:Partial<typeof DEFAULT_MAIN_LAYOUT>={},extra:Partial<NonNullable<SequenceClip['visual']>>={}):SequenceClip=>({id,name:id,trackId,startFrame:0,durationFrames:100,
  clock:{offset:r(0),rate:r(1),duration:r(100)},content,visual:{layout:{...DEFAULT_MAIN_LAYOUT,...layout},opacity:1,keyframes:[],...extra}} as SequenceClip);
const doc=(clips:SequenceClip[]):SequenceDocument=>({schemaVersion:2,id:'d',name:'d',revision:1,fps:r(30),resolution:{width:640,height:360},sequenceEndFrame:100,background:'#000000',
  assets:[{id:'img',kind:'image',file:'a.png',name:'a.png',fingerprint:'f',streams:[{index:0,kind:'video',duration:r(1),codec:'png',width:1280,height:720}]}],
  tracks:[{id:'v1',kind:'visual',name:'映像',enabled:true},{id:'v2',kind:'visual',name:'字幕',enabled:true}],transitions:[],transcripts:[],ducking:{enabled:false,strength:'mid'},clips} as SequenceDocument);
const snapshot=(items:Array<[string,number,number,number,number]>):PreviewHitDisplaySnapshot=>({documentId:'d',revision:1,frame:10,drawSerial:1,resolution:{width:640,height:360},
  viewport:{left:100,top:50,width:320,height:180},items:items.map(([clipId,x,y,width,height])=>({clipId,kind:'telop',hit:{x,y,width,height},scaleBox:{x,y,width,height}}))});
const geometry:RenderedSceneGeometry={documentId:'d',revision:1,frame:10,resolution:{width:640,height:360},
  videos:[{clipId:'main',source:{displayWidth:640,displayHeight:360,sampleAspectRatio:1,rotation:0},fittedSize:{width:640,height:360},transform:{x:0,y:0,scale:1,rotation:0,flipH:false,flipV:false,opacity:1},bounds:{x:0,y:0,width:640,height:360,rotation:0},transition:false,animated:false}]};
const video={kind:'video',assetId:'m',streamIndex:0} as SequenceClip['content'];
const telop={kind:'telop',data:{text:'字幕'}} as SequenceClip['content'];

it('converts client points to composition pixels and rejects points outside the preview',()=>{
  const s=snapshot([]);
  expect(compositionPoint({x:260,y:140},s)).toEqual({x:320,y:180});
  expect(compositionPoint({x:99,y:140},s)).toBeNull();
});

it('decides the backdrop by the basic layout only (95% of the area, not rotated)',()=>{
  const d=doc([]);
  expect(isBackdropClip(at('main','v1',video),d,geometry)).toBe(true);
  expect(isBackdropClip(at('main','v1',video,{scale:.975}),d,geometry)).toBe(true);  // 0.975²=95.06%
  expect(isBackdropClip(at('main','v1',video,{scale:.974}),d,geometry)).toBe(false); // 0.974²=94.87%
  expect(isBackdropClip(at('main','v1',video,{rotation:3}),d,geometry)).toBe(false);
  // 位置キー・登場は見ない（基本配置だけ）
  expect(isBackdropClip(at('main','v1',video,{},{enter:{kind:'slideIn',frames:20,direction:'left'}}),d,geometry)).toBe(true);
  // 大きいが横へずれた画像（幾何が無い時は素材の寸法で contain）
  expect(isBackdropClip(at('wide','v1',{kind:'image',assetId:'img'} as SequenceClip['content'],{scale:1.2,position:{x:.5,y:0}}),d,null)).toBe(false);
  expect(isBackdropClip(at('wide','v1',{kind:'image',assetId:'img'} as SequenceClip['content'],{scale:1.2}),d,null)).toBe(true);
});

it('returns candidates front to back, drops the backdrop, and keeps locked ones marked',()=>{
  const d=doc([at('main','v1',video),at('a','v2',telop),at('b','v2',telop),at('c','v1',telop)]);
  const s=snapshot([['main',0,0,640,360],['a',100,100,200,50],['b',150,110,200,50],['c',160,120,20,20]]);
  expect(pickCandidates({snapshot:s,document:d,geometry,frame:10,point:{x:170,y:125},locks:new Set(['v1'])}))
    .toEqual([{clipId:'c',trackId:'v1',locked:true},{clipId:'b',trackId:'v2',locked:false},{clipId:'a',trackId:'v2',locked:false}]);
  expect(pickCandidates({snapshot:s,document:d,geometry,frame:10,point:{x:600,y:20},locks:new Set()})).toEqual([]);
});

it('hits a line within LINE_HIT_PX screen pixels of the segment, not anywhere in its box',()=>{
  const line=at('l','v2',{kind:'shape',data:{kind:'line',x1:.1,y1:.1,x2:.9,y2:.9,color:'#fff',thickness:'medium'}} as SequenceClip['content']);
  const d=doc([line]),s=snapshot([['l',0,0,640,360]]);
  // 表示は合成の半分なので 8 画面 px＝16 合成 px。線 (64,36)→(576,324) 上の点 (320,180) から法線方向へ 15 と 17。
  const n={x:-.49,y:.872};
  expect(pickCandidates({snapshot:s,document:d,geometry:null,frame:10,point:{x:320+n.x*15,y:180+n.y*15},locks:new Set()})).toHaveLength(1);
  expect(pickCandidates({snapshot:s,document:d,geometry:null,frame:10,point:{x:320+n.x*17,y:180+n.y*17},locks:new Set()})).toEqual([]);
});
