/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mountSteelRims} from './steelRims';

// AI の縁は「流れる金属」。1 色に潰した 1×1 の絵を引き伸ばすと、縁は平らな 1 色で時々白く光るだけになる（Air の報告 11/29）。
// 縁の canvas は表示の大きさ × 画素密度で描き、場所ごとに違う金属の筋が流れること。

interface Call {name:string;args:unknown[]}
let glCalls:Call[];
let drawImages:unknown[][];
/** 2d の描き込みの先（どの縁の canvas に写したか）。 */
let drawTargets:HTMLCanvasElement[];
let webglContexts:number;
let frames:FrameRequestCallback[];
let reduced:boolean;
/** matchMedia で聞かれている問い合わせと、その change の聞き手（画素密度の問い合わせを試験から鳴らす）。 */
let media:{query:string;listeners:Set<()=>void>}[];
let measured:number;

function fakeGl(){
  const record=(name:string)=>(...args:unknown[])=>{glCalls.push({name,args});};
  return {
    VERTEX_SHADER:1,FRAGMENT_SHADER:2,COMPILE_STATUS:3,LINK_STATUS:4,ARRAY_BUFFER:5,STATIC_DRAW:6,FLOAT:7,TRIANGLES:8,
    createShader:(kind:number)=>({kind}),shaderSource:record('shaderSource'),compileShader:()=>{},getShaderParameter:()=>true,deleteShader:()=>{},
    createProgram:()=>({}),attachShader:()=>{},linkProgram:()=>{},getProgramParameter:()=>true,useProgram:()=>{},deleteProgram:()=>{},
    createBuffer:()=>({}),bindBuffer:()=>{},bufferData:()=>{},deleteBuffer:()=>{},getAttribLocation:()=>0,enableVertexAttribArray:()=>{},vertexAttribPointer:()=>{},
    getUniformLocation:(_p:unknown,name:string)=>name,uniform1f:record('uniform1f'),uniform2f:record('uniform2f'),
    viewport:record('viewport'),drawArrays:record('drawArrays'),isContextLost:()=>false,getExtension:()=>null,
  };
}

function addRim(root:HTMLElement,box:{width:number;height:number}){
  const button=document.createElement('button');
  const rim=document.createElement('canvas');
  rim.setAttribute('data-steel-ai-rim','');
  rim.width=1;rim.height=1;
  rim.getBoundingClientRect=()=>(measured++,{width:box.width,height:box.height,x:0,y:0,top:0,left:0,right:box.width,bottom:box.height,toJSON(){return {};}}) as DOMRect;
  button.append(rim);
  root.append(button);
  return {rim,button};
}

function mountBand(box:{width:number;height:number}){
  const root=document.createElement('main');
  const button=document.createElement('button');
  const rim=document.createElement('canvas');
  rim.setAttribute('data-steel-ai-rim','');
  rim.width=1;rim.height=1;
  rim.getBoundingClientRect=()=>(measured++,{width:box.width,height:box.height,x:0,y:0,top:0,left:0,right:box.width,bottom:box.height,toJSON(){return {};}}) as DOMRect;
  button.append(rim);
  root.append(button);
  document.body.append(root);
  return {root,rim,button};
}

beforeEach(()=>{
  glCalls=[];drawImages=[];drawTargets=[];webglContexts=0;frames=[];reduced=false;media=[];measured=0;
  vi.stubGlobal('WebGLRenderingContext',function WebGLRenderingContext(){});
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{frames.push(cb);return frames.length;});
  vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.stubGlobal('matchMedia',(query:string)=>{
    const entry={query,listeners:new Set<()=>void>()};
    media.push(entry);
    return {matches:query.includes('reduced-motion')&&reduced,
      addEventListener:(_type:string,listener:()=>void)=>{entry.listeners.add(listener);},
      removeEventListener:(_type:string,listener:()=>void)=>{entry.listeners.delete(listener);}};
  });
  window.matchMedia=globalThis.matchMedia;
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation(function(this:HTMLCanvasElement,kind:string){
    if(kind==='webgl'){webglContexts++;return fakeGl() as unknown as WebGLRenderingContext;}
    const canvas=this;
    return {drawImage:(...args:unknown[])=>{drawImages.push(args);drawTargets.push(canvas);},clearRect(){}} as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,');
});

afterEach(()=>{
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(window,'devicePixelRatio',{value:1,configurable:true});
});

function setDpr(value:number){Object.defineProperty(window,'devicePixelRatio',{value,configurable:true});}
const lastViewport=()=>glCalls.filter(c=>c.name==='viewport').at(-1)?.args;
const fragmentSource=()=>String(glCalls.filter(c=>c.name==='shaderSource')[1]?.args[1]);

it('縁の canvas は表示の大きさ × 画素密度で描く（MacBook Air の dpr 2）',()=>{
  setDpr(2);
  const {root,rim}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  frames.shift()?.(1000);
  expect([rim.width,rim.height]).toEqual([206,64]);
  expect(lastViewport()).toEqual([0,0,206,64]);
  expect(drawImages.at(-1)).toEqual([expect.anything(),0,120-64,206,64,0,0,206,64]);
  stop?.();
});

it('外付けの画面（dpr 1）でも同じ縁の大きさに合わせる',()=>{
  setDpr(1);
  const {root,rim}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  frames.shift()?.(1000);
  expect([rim.width,rim.height]).toEqual([103,32]);
  expect(lastViewport()).toEqual([0,0,103,32]);
  stop?.();
});

it('描く元の絵より大きい縁は縦横比を保って縮める',()=>{
  setDpr(2);
  const {root,rim}=mountBand({width:400,height:100});
  const stop=mountSteelRims(root);
  frames.shift()?.(1000);
  expect([rim.width,rim.height]).toEqual([360,90]);
  stop?.();
});

it('AI の縁は 1 点に潰さず、場所ごとの金属の筋を残す（色だけを 1 つにする）',()=>{
  const {root}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  expect(fragmentSource()).toContain('hue2rgb');
  expect(fragmentSource()).not.toMatch(/p\s*=\s*vec2\(0\.0\)/);
  stop?.();
});

it('動きを減らす設定では、同じ大きさで 1 回だけ止め絵を描く',()=>{
  reduced=true;
  setDpr(2);
  const {root,rim}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  expect(frames).toHaveLength(0);
  expect([rim.width,rim.height]).toEqual([206,64]);
  expect(drawImages).toHaveLength(1);
  stop?.();
});

it('窓を画素密度の違う画面へ移すと描き直す（止まっている無効の間も縁を空にしない）',()=>{
  setDpr(1);
  const {root,rim}=mountBand({width:103.2,height:32});
  (rim.parentElement as HTMLButtonElement).disabled=true;
  const stop=mountSteelRims(root);
  expect(frames).toHaveLength(0);
  const before=drawImages.length;
  setDpr(2);
  window.dispatchEvent(new Event('resize'));
  expect([rim.width,rim.height]).toEqual([206,64]);
  expect(drawImages.length).toBe(before+1);
  expect(drawImages.at(-1)).toEqual([expect.anything(),0,120-64,206,64,0,0,206,64]);
  stop?.();
});

const densityQueries=()=>media.filter(entry=>entry.query.includes('dppx'));

it('画素密度の問い合わせ（resolution: Xdppx）が外れたら測り直し、次の密度の問い合わせへ聞き手を移す',()=>{
  setDpr(1);
  const {root,rim}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  frames.shift()?.(1000);
  const first=densityQueries().at(-1)!;
  expect(first.query).toBe('(resolution: 1dppx)');
  expect(first.listeners.size).toBe(1);
  setDpr(2);
  [...first.listeners].forEach(listener=>listener());
  expect([rim.width,rim.height]).toEqual([206,64]);
  expect(first.listeners.size).toBe(0);
  const second=densityQueries().at(-1)!;
  expect(second.query).toBe('(resolution: 2dppx)');
  expect(second.listeners.size).toBe(1);
  stop?.();
  expect(second.listeners.size).toBe(0);
});

it('画面の中身が変わっても（無効の入切・子の出し入れ）大きさは測り直さない',async()=>{
  const {root,button}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  const after=measured;
  expect(after).toBe(1);
  button.disabled=true;
  root.append(document.createElement('span'));
  await new Promise(resolve=>setTimeout(resolve,0));
  button.disabled=false;
  await new Promise(resolve=>setTimeout(resolve,0));
  expect(measured).toBe(after);
  stop?.();
});

// 縦タブの「AI に頼む」（34px 幅・縦長）とホームの帯が同じ囲いに並んでも、全部の縁を流す。WebGL は 1 つだけで、各 canvas へ写す。
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
const drawsTo=(rim:HTMLCanvasElement)=>drawTargets.filter(target=>target===rim).length;

it('縁の canvas が複数あれば全部を同じ金属で流す（WebGL は 1 つ、各 canvas の大きさで描いて写す）',()=>{
  setDpr(2);
  const root=document.createElement('main');
  document.body.append(root);
  const band=addRim(root,{width:103.2,height:32}).rim;
  const rail=addRim(root,{width:34,height:110}).rim;
  const stop=mountSteelRims(root);
  expect(webglContexts).toBe(1);
  expect([band.width,band.height]).toEqual([206,64]);
  // 縦長の縁は描く元の絵（360×120）に縦横比を保って収める。
  expect([rail.width,rail.height]).toEqual([37,120]);
  const before=[drawsTo(band),drawsTo(rail)];
  frames.shift()?.(1000);
  expect([drawsTo(band)-before[0]!,drawsTo(rail)-before[1]!]).toEqual([1,1]);
  expect(frames).toHaveLength(1);
  stop?.();
});

it('無効の縁だけ止め、ほかの縁は流し続ける',()=>{
  const root=document.createElement('main');
  document.body.append(root);
  const flowing=addRim(root,{width:103.2,height:32}).rim;
  const off=addRim(root,{width:34,height:110});
  off.button.disabled=true;
  const stop=mountSteelRims(root);
  const before=[drawsTo(flowing),drawsTo(off.rim)];
  frames.shift()?.(1000);
  frames.shift()?.(1100);
  expect(drawsTo(flowing)-before[0]!).toBe(2);
  expect(drawsTo(off.rim)-before[1]!).toBe(0);
  stop?.();
});

it('後から出た縁も流し、外した縁には描かない',async()=>{
  const root=document.createElement('main');
  document.body.append(root);
  const first=addRim(root,{width:103.2,height:32});
  const stop=mountSteelRims(root);
  const later=addRim(root,{width:34,height:110}).rim;
  await flush();
  frames.shift()?.(1000);
  expect(drawsTo(later)).toBeGreaterThan(0);
  first.button.remove();
  await flush();
  const before=drawsTo(first.rim);
  frames.shift()?.(1100);
  expect(drawsTo(first.rim)).toBe(before);
  expect(drawsTo(later)).toBeGreaterThan(1);
  stop?.();
});

it('動きを減らす設定では、どの縁にも 1 回ずつ止め絵を描いて止める',()=>{
  reduced=true;
  const root=document.createElement('main');
  document.body.append(root);
  const a=addRim(root,{width:103.2,height:32}).rim;
  const b=addRim(root,{width:34,height:110}).rim;
  const stop=mountSteelRims(root);
  expect(frames).toHaveLength(0);
  expect([drawsTo(a),drawsTo(b)]).toEqual([1,1]);
  stop?.();
});

// 2026-12-04 の持ち主の指示: 差し色は金。AI の縁は色を時間で巡らせず、アプリのアイコンと同じ金 1 色の金属を流す。
const uniforms=(name:string)=>glCalls.filter(c=>c.name==='uniform1f'&&c.args[0]===name).map(c=>c.args[1]);
/** 何番目の描画（drawArrays）が、どの彩度（u_sat）で描かれたか。 */
function drawnSaturations(){
  const out:unknown[]=[];let sat:unknown;
  for(const call of glCalls){
    if(call.name==='uniform1f'&&call.args[0]==='u_sat') sat=call.args[1];
    if(call.name==='drawArrays') out.push(sat);
  }
  return out;
}

it('AI の縁は金 1 色で流す（色を時間で巡らせない）',()=>{
  const {root}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  frames.shift()?.(1000);
  frames.shift()?.(2000);
  expect(uniforms('u_rb')).toEqual([0]);
  expect(uniforms('u_hue')).toEqual([43.6]);
  // 最初の 2 枚は止め絵（銀・金）。その後の縁の描画は全部、金。
  const drawn=drawnSaturations();
  expect(drawn.length).toBeGreaterThan(2);
  expect(drawn.slice(0,2)).toEqual([0,0.36]);
  expect(new Set(drawn.slice(2))).toEqual(new Set([0.36]));
  stop?.();
});

it('銀と金の止め絵を 1 枚ずつ出し、外す時に両方消す',()=>{
  const {root}=mountBand({width:103.2,height:32});
  const stop=mountSteelRims(root);
  expect(root.style.getPropertyValue('--steel-silver-rim')).toMatch(/^url\("data:image\/png/);
  expect(root.style.getPropertyValue('--steel-gold-rim')).toMatch(/^url\("data:image\/png/);
  stop?.();
  expect(root.style.getPropertyValue('--steel-silver-rim')).toBe('');
  expect(root.style.getPropertyValue('--steel-gold-rim')).toBe('');
});

it('金の止め絵は指定した要素へ出す（ホーム: 縁は AI のボタンの囲いだけ、金の止め絵はホーム全体）',()=>{
  const home=document.createElement('div');
  document.body.append(home);
  const {root}=mountBand({width:103.2,height:32});
  home.append(root);
  const stop=mountSteelRims(root,home);
  expect(home.style.getPropertyValue('--steel-gold-rim')).toMatch(/^url\("data:image\/png/);
  expect(root.style.getPropertyValue('--steel-gold-rim')).toBe('');
  // 銀の止め絵は囲いだけ（ホームの銀の金具は変えない）。
  expect(root.style.getPropertyValue('--steel-silver-rim')).toMatch(/^url\("data:image\/png/);
  expect(home.style.getPropertyValue('--steel-silver-rim')).toBe('');
  stop?.();
  expect(home.style.getPropertyValue('--steel-gold-rim')).toBe('');
});
