/** @vitest-environment jsdom */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DEFAULT_COLOR_GRADE} from '../../core/colorGrade';
import {applySequenceCommand} from '../../core/sequence/commands';
import type {SequenceAsset, SequenceDocument} from '../../core/sequence/model';
import {ScenePlan} from '../../core/sequence/scenePlan';
import {buildTrialSwap} from '../../core/sequence/trialSwap';
import {buildImageDocument} from '../../server/sequence/createDocuments';
import {NativeSceneRenderer} from './sceneRenderer';

const gpu = vi.hoisted(()=>({render:vi.fn(),dispose:vi.fn(),releaseTextures:vi.fn(),maxStillDimension:4096}));
vi.mock('./compositor',()=>({NativeCompositor:class {
  maxStillDimension=gpu.maxStillDimension;
  render=gpu.render;
  dispose=gpu.dispose;
  releaseTextures=gpu.releaseTextures;
}}));

const asset = (id:string,kind:SequenceAsset['kind']='image'):SequenceAsset=>({id,name:id,file:id,fingerprint:id,kind,streams:[]});
const lut = asset('colors.cube','lut');
const cube='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1';
const grade={...DEFAULT_COLOR_GRADE,curves:{red:[{x:0,y:0},{x:50,y:62},{x:100,y:100}]}};
const image=(id:string)=>asset(id+'.png');
function fixture(assets:SequenceAsset[],withLut=false):SequenceDocument {
  let doc=buildImageDocument('画像の補正',assets.map(asset=>({asset,name:asset.name})),undefined);
  doc={...doc,assets:[...doc.assets,lut]};
  for(const clip of doc.clips)doc=applySequenceCommand(doc,{type:'update-clip',clipId:clip.id,
    patch:{visual:{...clip.visual!,colorGrade:grade,...(withLut?{lut:{assetId:lut.id,intensity:.5}}:{})}}});
  return doc;
}
const renderers:NativeSceneRenderer[]=[];
const revoke=vi.fn();
const create=vi.fn(()=>'blob:'+crypto.randomUUID());
function open(project='project',freshTree=false) {
  const mount=document.body.appendChild(document.createElement('div'));
  const renderer=new NativeSceneRenderer(mount,project,id=>`/asset/${project}/${id}`,{}, {freshTree,previewLutRecovery:!freshTree});
  renderers.push(renderer);
  return renderer;
}
beforeEach(()=>{
  vi.clearAllMocks();
  gpu.maxStillDimension=4096;
  Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}});
  vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockReturnValue(3840);
  vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockReturnValue(2160);
  Object.defineProperty(HTMLImageElement.prototype,'decode',{configurable:true,value:vi.fn(async()=>{})});
  vi.spyOn(HTMLCanvasElement.prototype,'toBlob').mockImplementation(callback=>callback(new Blob(['PNG'],{type:'image/png'})));
  Object.defineProperties(URL,{createObjectURL:{value:create,configurable:true},revokeObjectURL:{value:revoke,configurable:true}});
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(cube)));
});
afterEach(()=>{
  for(const renderer of renderers.splice(0))renderer.dispose();
  document.body.replaceChildren();
  Reflect.deleteProperty(URL,'createObjectURL');Reflect.deleteProperty(URL,'revokeObjectURL');
  vi.unstubAllGlobals();vi.restoreAllMocks();
});
const rgba4k=3840*2160*4;

it('draws a pasted grade containing only color wheels through the still compositor',async()=>{
  const doc=fixture([image('one')]),clip=doc.clips[0]!,renderer=open();
  const wheels={lift:{x:0,y:0,level:20},gamma:{x:0,y:0,level:0},gain:{x:0,y:0,level:0}};
  const colorGrade={...DEFAULT_COLOR_GRADE,wheels};
  clip.visual={...clip.visual!,colorGrade};
  await renderer.render(new ScenePlan(doc),0);
  expect(gpu.render).toHaveBeenCalledTimes(1);
  expect(gpu.render.mock.calls[0]![0][0]).toMatchObject({grade:colorGrade});
});

it('reuses the raster for repeated uses and comparison, and evicts a changed grade',async()=>{
  const a=image('one'),b=image('two'),doc=fixture([a,b,a],true),renderer=open();
  const plan=new ScenePlan(doc);
  for(const clip of doc.clips)await renderer.render(plan,clip.startFrame);
  expect(gpu.render).toHaveBeenCalledTimes(2);
  await renderer.render(plan,0,true);
  await renderer.render(plan,0);
  expect(gpu.render).toHaveBeenCalledTimes(3);
  const changed={...doc,revision:doc.revision+1,clips:doc.clips.map(clip=>({...clip,visual:{...clip.visual!,
    colorGrade:{...grade,brightness:12}}}))};
  await renderer.render(new ScenePlan(changed),0);
  expect(gpu.render).toHaveBeenCalledTimes(4);
  expect(renderer.lastDrawTiming()?.stillColorBytes).toBeGreaterThanOrEqual(rgba4k);
  expect(renderer.lastDrawTiming()?.stillColorBytes).toBeLessThan(rgba4k*2);
  expect(revoke).toHaveBeenCalledTimes(3);
});

it('caps retained 4K stills, including separate uses of the same grade',async()=>{
  const assets=Array.from({length:10},(_,i)=>image('photo-'+i)),doc=fixture([...assets,assets[0]!]),renderer=open();
  const plan=new ScenePlan(doc);
  for(const clip of doc.clips){
    await renderer.render(plan,clip.startFrame);
    const retained=renderer.lastDrawTiming()!.stillColorBytes!;
    expect(retained-rgba4k-new Blob(['PNG']).size).toBeLessThanOrEqual(256*1024*1024);
  }
  expect(gpu.render).toHaveBeenCalledTimes(11);
});

it('reuses a mounted still larger than the budget and releases it when the next image replaces it',async()=>{
  gpu.maxStillDimension=8192;
  vi.mocked(Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'naturalWidth')!.get!).mockReturnValue(8192);
  vi.mocked(Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'naturalHeight')!.get!).mockReturnValue(8192);
  const doc=fixture([image('large'),image('next')]),plan=new ScenePlan(doc),renderer=open();
  await renderer.render(plan,0);
  const url=create.mock.results[0]!.value;
  await renderer.render(plan,1);
  expect(gpu.render).toHaveBeenCalledTimes(1);
  expect(renderer.lastDrawTiming()!.stillColorBytes).toBeGreaterThan(256*1024*1024);
  expect(revoke).not.toHaveBeenCalled();
  await renderer.render(plan,doc.clips[1]!.startFrame);
  expect(gpu.render).toHaveBeenCalledTimes(2);
  expect(revoke.mock.calls).toEqual([[url]]);
  renderer.dispose();
  expect(revoke).toHaveBeenCalledTimes(2);
});

function distinctLutStills() {
  const doc=fixture(Array.from({length:9},(_,i)=>image('photo-'+i)));
  const luts=doc.clips.map((_,i)=>asset('color-'+i+'.cube','lut'));
  return {...doc,assets:[...doc.assets,...luts],clips:doc.clips.map((clip,i)=>({...clip,visual:{...clip.visual!,lut:{assetId:luts[i]!.id,intensity:.5}}}))};
}

it('keeps the nine LUTs used by simultaneous layers for the next frame',async()=>{
  vi.spyOn(performance,'now').mockReturnValue(0);
  const doc=distinctLutStills(),renderer=open();
  const tracks=doc.clips.map((_,i)=>({...doc.tracks[0]!,id:'visual-'+i}));
  const plan=new ScenePlan({...doc,tracks,clips:doc.clips.map((clip,i)=>({...clip,trackId:tracks[i]!.id,startFrame:0}))});
  await renderer.render(plan,0);
  expect(fetch).toHaveBeenCalledTimes(9);
  await renderer.render(plan,1);
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(gpu.render).toHaveBeenCalledTimes(9);
  const edited={...plan.document,revision:plan.document.revision+1,clips:plan.document.clips.map(clip=>({
    ...clip,visual:{...clip.visual!,colorGrade:{...grade,brightness:12}},
  }))};
  await renderer.render(new ScenePlan(edited),2);
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(gpu.render).toHaveBeenCalledTimes(18);
});

it('returns an already baked still even when its parsed LUT has left the cache',async()=>{
  vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockReturnValue(640);
  vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockReturnValue(360);
  const doc=distinctLutStills(),renderer=open('export',true),plan=new ScenePlan(doc);
  for(const clip of doc.clips)await renderer.render(plan,clip.startFrame);
  expect(fetch).toHaveBeenCalledTimes(9);
  await renderer.render(plan,0);
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(gpu.render).toHaveBeenCalledTimes(9);
});

it('uses a baked preview without its LUT table and verifies the file only when the previous check expires',async()=>{
  let now=0;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockReturnValue(640);
  vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockReturnValue(360);
  const oneByte=new Response('L',{status:206}),parse=vi.spyOn(oneByte,'text');
  const request=vi.fn<typeof fetch>(async (_url,init)=>init?.headers?oneByte:new Response(cube));
  vi.stubGlobal('fetch',request);
  const doc=distinctLutStills(),renderer=open(),plan=new ScenePlan(doc);
  for(const clip of doc.clips)await renderer.render(plan,clip.startFrame);
  await renderer.render(plan,0);
  expect(request).toHaveBeenCalledTimes(9);
  now=5200;
  await renderer.render(plan,1);
  expect(request).toHaveBeenCalledTimes(10);
  expect(request.mock.calls[9]![1]).toMatchObject({headers:{Range:'bytes=0-0'}});
  expect(parse).not.toHaveBeenCalled();
  expect(renderer.geometry()?.stillLutUnavailable).toBeUndefined();
  expect(gpu.render).toHaveBeenCalledTimes(9);
});

it('rebuilds for a trial and its adopted replacement and releases the project buffers',async()=>{
  const a=image('one'),b=image('two'),doc=fixture([a,b],true),renderer=open('one');
  await renderer.render(new ScenePlan(doc),0);
  const chosen=buildTrialSwap(doc,{clipId:doc.clips[0]!.id,assetId:b.id,endMode:'loop',generation:1});
  if(!chosen.ok)throw new Error(chosen.reason);
  await renderer.render(new ScenePlan(chosen.preview),0);
  expect(gpu.render.mock.calls[1]![0][0].source.src).toContain('/two.png');
  await renderer.render(new ScenePlan(applySequenceCommand(doc,chosen.command)),0);
  expect(gpu.render).toHaveBeenCalledTimes(2);
  renderer.clear();
  expect(gpu.releaseTextures).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledTimes(2);
  await renderer.render(new ScenePlan(doc),0);
  expect(gpu.render).toHaveBeenCalledTimes(3);
  renderer.dispose();
  expect(gpu.dispose).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledTimes(3);
  await expect(renderer.render(new ScenePlan(doc),0)).rejects.toThrow('閉じられ');
  const next=open('two');
  await next.render(new ScenePlan(doc),0);
  expect(gpu.render.mock.calls[3]![0][0].source.src).toContain('/asset/two/one.png');
});

it('rechecks a warm LUT during preview and recovers when the original file is restored',async()=>{
  let now=0;
  vi.spyOn(performance,'now').mockImplementation(()=>now);
  const request=vi.fn()
    .mockResolvedValueOnce(new Response(cube))
    .mockResolvedValueOnce(new Response('gone',{status:404}))
    .mockResolvedValueOnce(new Response(cube));
  vi.stubGlobal('fetch',request);
  const doc=fixture([image('one')],true),plan=new ScenePlan(doc),renderer=open();
  await renderer.render(plan,0);
  now=5200;
  await renderer.render(plan,1);
  expect(request.mock.calls[1]![1]).toMatchObject({headers:{Range:'bytes=0-0'}});
  expect(renderer.geometry()?.stillLutUnavailable).toBe(true);
  now=10400;
  await renderer.render(plan,2);
  expect(renderer.geometry()?.stillLutUnavailable).toBeUndefined();
  expect(gpu.render).toHaveBeenCalledTimes(2);
});

it('closing a project while PNG encoding is pending does not leave a URL after disposal',async()=>{
  let complete:BlobCallback|undefined;
  vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(callback=>{complete=callback;});
  const doc=fixture([image('one')]),renderer=open(),task=renderer.render(new ScenePlan(doc),0);
  const stopped=expect(task).rejects.toThrow();
  await vi.waitFor(()=>expect(complete).toBeTypeOf('function'));
  renderer.dispose();
  complete!(new Blob(['PNG']));
  await stopped;
  expect(create).not.toHaveBeenCalled();
  expect(gpu.dispose).toHaveBeenCalledTimes(1);
});

it.each([404,422,200])('keeps the image and curves visible with a notice when a LUT is unavailable (%i)',async status=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(status===200?'broken cube':'unavailable',{status})));
  const doc=fixture([image('one')],true),plan=new ScenePlan(doc),renderer=open();
  await renderer.render(plan,0);
  expect(renderer.geometry()).toMatchObject({frame:0,stillLutUnavailable:true});
  expect(gpu.render.mock.calls[0]![0][0]).toMatchObject({grade,lut:undefined});
  await renderer.render(plan,1);
  expect(gpu.render).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  await renderer.render(plan,2,true);
  expect(renderer.geometry()?.stillLutUnavailable).toBeUndefined();
});
