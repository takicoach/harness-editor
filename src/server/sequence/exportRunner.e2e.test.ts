import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once, type EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type LaunchOptions } from 'playwright-core';
import { resolveNativeChromiumBin } from '../resolveNativeChromium';
import { chromiumExportWorker, EXPORT_JPEG_QUALITY, openRenderSurface } from './exportRunner';
import { intermediateDifference, intermediateMismatch } from './intermediateCompare';
import {execFileSync} from 'node:child_process';
import {resolveFfmpegBin} from '../resolveFfmpeg';
import { decodePngRgba } from '../pngRgba';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordExportDiagnostic } from './exportDiagnostic';
import { exportPublicError } from './exportPublicError';
import { renderCanvasExport } from './exportCanvas';
import { isExportFailure } from './exportParallel';

const chromiumBin = resolveNativeChromiumBin();
if (!chromiumBin.ok && process.env.HARNESS_REQUIRE_CAPTURE_E2E === '1') throw new Error('描画画面の失敗検証にChromiumが必要です');
// Each case stands in for native-render.html in one failure mode.
const pages: Record<string, { status: number; html: string }> = {
  '/missing': { status: 404, html: 'not found' },
  '/never-ready': { status: 200, html: '<div id="stage"></div>' },
  '/webgl-prepare': { status: 200, html: `<meta charset="utf-8"><div id="stage" style="background:#c05240;width:100vw;height:100vh"></div><script>
    if (!new URLSearchParams(location.search).has('host')) {
      const gl=document.createElement('canvas').getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,preserveDrawingBuffer:true});
      if (!gl) window.harnessNativeError='独自プレビューにはWebGL2が必要です';
      else { window.harnessNativeFrame=async frame=>{if(frame>0) throw new Error('terminal fixture failure');}; window.harnessNativeReady=true; }
    }
  </script>` },
  '/crashes': { status: 200, html: '<div id="stage"></div><script>setTimeout(()=>{throw new Error("renderer exploded")},0)</script>' },
  '/stalls': { status: 200, html: '<div id="stage"></div><script>window.harnessNativeFrame=(frame)=>{console.info("[sme-export-stage] "+frame+" decode");console.info("[sme-export-stage] "+frame+" compose C:/private?token=secret");return new Promise(()=>{})};window.harnessNativeReady=true</script>' },
  '/gpu-order': { status: 200, html: `<div id="stage"></div><script>
    let lost=false, finishEvent;
    const delayedEvent=new Promise(resolve=>{finishEvent=resolve});
    window.harnessNativeGpuContextLost=()=>lost;
    window.harnessNativeFrame=async frame=>{
      if(frame===0){
        lost=true;
        setTimeout(()=>window.dispatchEvent(new Event('webglcontextlost')),50);
        throw new Error('simulated GPU failure');
      }
      lost=false;
      if(frame===1)await delayedEvent;
      if(frame===2)throw new Error('unrelated draw failure');
    };
    window.addEventListener('webglcontextlost',()=>{
      console.info('[sme-export-stage] 0 gpu-context-lost');
      finishEvent();
    });
    window.harnessNativeReady=true;
  </script>` },
  // The host page and the drawing page both paint white, so only a transparent capture has alpha. The drawing page is
  // ready, and shows its 8px red square, only when the renderer parameters reach the iframe URL.
  '/graphics': { status: 200, html: '<style>html,body{margin:0;background:#fff}</style><div id="stage"></div>'
    + '<script>if(new URLSearchParams(location.search).get("layers")==="graphics"){document.body.insertAdjacentHTML("beforeend","<div style=\\"position:fixed;left:0;top:0;width:8px;height:8px;background:#f00\\"></div>");window.harnessNativeFrame=async()=>{};window.harnessNativeReady=true}</script>' },
  '/solid': {status:200,html:'<style>html,body{margin:0;overflow:hidden;background:#fff}#stage{width:640px;height:360px;background:rgb(200,0,120)}</style><div id="stage"></div><script>window.harnessNativeFrame=async n=>{document.getElementById("stage").style.background="rgb(200,"+(n*10)+",120)";};window.harnessNativeReady=true</script>'},
  '/paints': {status:200,html:`<style>html,body{margin:0;overflow:hidden}#stage{width:640px;height:360px;background:linear-gradient(35deg,#027b96,#f87329)}canvas{position:absolute}#text{position:absolute;left:40px;top:90px;font:32px sans-serif;color:white;padding:16px;background:#1239;backdrop-filter:blur(7px);border-radius:12px;text-shadow:2px 3px 4px #000;transform:rotate(-3deg)}</style><div id="stage"><canvas width="640" height="360"></canvas><div id="text"></div></div><script>window.harnessNativeFrame=async n=>{const ctx=document.querySelector('canvas').getContext('2d');ctx.clearRect(0,0,640,360);ctx.fillStyle='hsl('+(n*67)+',80%,45%)';ctx.fillRect(n*13,20,280,270);document.querySelector('#text').textContent='字幕 Frame '+n;await document.fonts.ready;};window.harnessNativeReady=true</script>`},
};
let server: Server, browser: Browser;
let onCanvasPreparation: (() => void) | undefined;
beforeAll(async () => {
  if (!chromiumBin.ok) return;
  // The first path segment selects the case: `${origin}/native-render.html` becomes `/<case>/native-render.html`.
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const page = pages[`/${url.pathname.split('/')[1]}`];
    res.writeHead(page?.status ?? 404, { 'content-type': 'text/html' }).end(page?.html ?? 'not found');
    if (url.searchParams.get('canvas') === '1') onCanvasPreparation?.();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({ executablePath: chromiumBin.bin });
});
afterAll(async () => { await browser?.close(); server?.close(); });
const open = (name: string, { params, transparent, frameMs = 300, diagnostic }: Pick<import('./exportRunner').RenderLimits,'transparent'|'frameMs'|'diagnostic'> & {params?:Record<string,string>} = {}) => openRenderSurface(browser, `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`,
  { projectId: 'case', jobId: 'job', params }, { width: 32, height: 32 }, { readyMs: 500, frameMs, transparent, diagnostic });

it.skipIf(!chromiumBin.ok)('names the HTTP status when the render page cannot be loaded', async () => {
  await expect(open('missing')).rejects.toThrow('書き出し用の描画画面を読み込めませんでした（HTTP 404）');
});
it.skipIf(!chromiumBin.ok)('says the renderer did not become ready instead of a Playwright timeout', async () => {
  const diagnostic = vi.fn(() => { throw new Error('unwritable'); });
  await expect(open('never-ready',{diagnostic})).rejects.toThrow('書き出し用の描画画面の準備が 0.5 秒以内に終わりませんでした');
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith({stage:'prepare',outcome:'timeout'});
});
it.skipIf(!chromiumBin.ok)('reports a renderer script error seen while waiting for readiness', async () => {
  const diagnostic = vi.fn();
  await expect(open('crashes',{diagnostic})).rejects.toThrow('書き出し用の描画画面でエラーが起きました: renderer exploded');
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith({stage:'prepare',outcome:'failed'});
});
it.skipIf(!chromiumBin.ok).each(['disconnect','cancel','encoder'] as const)(
  'attributes %s while Canvas prepares without changing the original outcome', async cause => {
    if (!chromiumBin.ok) throw new Error('Chromium required');
    const root = await mkdtemp(join(tmpdir(),'canvas-prepare-'));
    vi.stubEnv('HARNESS_USER_DIR',root);
    const diagnostic = vi.fn(recordExportDiagnostic);
    const controller = new AbortController();
    let owned: Browser | undefined, rejectEncoder!: (error: Error) => void;
    const encoderClosed = new Promise<void>((_, reject) => { rejectEncoder = reject; });
    const encoderError = new Error('isolated encoder failure');
    const launch = { attempts: 1, launch: async (options: LaunchOptions) => (owned = await chromium.launch(options)) };
    onCanvasPreparation = () => {
      if (cause === 'cancel') controller.abort();
      else if (cause === 'encoder') rejectEncoder(encoderError);
      // Deliver the disconnection notification before the outstanding Playwright call rejects.
      else if (owned) {
        (owned as Browser & Pick<EventEmitter,'emit'>).emit('disconnected',owned);
        void owned.close().catch(() => undefined);
      }
    };
    try {
      const error = await renderCanvasExport({ executablePath: chromiumBin.bin,
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}/never-ready`,
        target: {projectId:'fixture',jobId:'test'}, resolution:{width:32,height:32}, fps:{num:30,den:1},
        frames:1, quality:'high', signal:controller.signal, encoderClosed, launch, diagnostic, readyMs:5000,
        write:async()=>undefined, referenceFrames:new Set(), reference:async()=>undefined, progress:()=>undefined,
      }).catch(error => error);
      if (cause === 'disconnect') {
        expect(error).toMatchObject({message:'書き出し用のブラウザが途中で終了しました'});
        expect(isExportFailure(error)).toBe(true);
        const entry = {stage:'prepare',outcome:'failed',browserDisconnected:true};
        expect(diagnostic).toHaveBeenCalledExactlyOnceWith(entry);
        await vi.waitFor(async () => {
          expect(JSON.parse(await readFile(join(root,'export-diagnostics','1.json'),'utf8')))
            .toEqual({at:expect.any(String),...entry});
        });
      } else {
        expect(error).toBe(cause === 'cancel' ? controller.signal.reason : encoderError);
        expect(diagnostic).not.toHaveBeenCalled();
      }
    } finally {
      onCanvasPreparation = undefined;
      await owned?.close();
      vi.unstubAllEnvs();
      await rm(root,{recursive:true,force:true});
    }
  }, 20_000);
it.skipIf(!chromiumBin.ok)('gives up on a frame the renderer never finishes and names the frame', async () => {
  const surface = await open('stalls');
  await expect(surface.capture(4)).rejects.toThrow('5 コマ目の描画が 0.3 秒以内に終わりませんでした');
});
it.skipIf(!chromiumBin.ok)('records a bounded, allowlisted renderer stage without changing a stalled export error', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('local log unavailable'); });
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/stalls`;
    const surface = await openRenderSurface(browser, origin, {projectId:'private-project',jobId:'token=secret'},
      {width:32,height:32}, {frameMs:300, diagnostic: entry => console.warn('[sme] export stall', entry)});
    await expect(surface.capture(11)).rejects.toThrow('12 コマ目の描画が 0.3 秒以内に終わりませんでした');
    expect(warn.mock.calls).toEqual([['[sme] export stall', {
      frame:12, stage:'decode', outcome:'timeout', rendererCrashed:false, browserDisconnected:false,
    }]]);
  } finally { warn.mockRestore(); }
});
it.skipIf(!chromiumBin.ok)('records GPU loss before a delayed event and does not attribute it to another frame', async () => {
  const root = await mkdtemp(join(tmpdir(), 'export-gpu-diagnostics-'));
  vi.stubEnv('HARNESS_USER_DIR', root);
  const report = vi.fn(recordExportDiagnostic);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gpu-order`;
  const surface = await openRenderSurface(browser, origin, {projectId:'fixture',jobId:'test'},
    {width:32,height:32}, {frameMs:5000, diagnostic:report});
  try {
    const original = await openRenderSurface(browser, origin, {projectId:'fixture',jobId:'original'},
      {width:32,height:32}, {frameMs:5000});
    const publicFailure = (error: unknown) => exportPublicError((error as Error).message);
    const expected = await original.capture(0).catch(publicFailure);
    await original.close?.();
    expect(expected).toBe('書き出しに必要なファイルや処理を確認できませんでした。');
    await expect(surface.capture(0).catch(publicFailure)).resolves.toBe(expected);
    expect(report.mock.calls[0]?.[0]).toMatchObject({frame:1,gpuContextLost:true});
    await surface.capture(1);
    expect(report).toHaveBeenCalledTimes(1);
    await expect(surface.capture(2)).rejects.toThrow('unrelated draw failure');
    expect(report.mock.calls[1]?.[0]).not.toHaveProperty('gpuContextLost');
    await vi.waitFor(async () => {
      const entries = await Promise.all(['1.json','2.json'].map(async file =>
        JSON.parse(await readFile(join(root,'export-diagnostics',file),'utf8'))));
      expect(entries).toEqual(expect.arrayContaining([
        {at:expect.any(String),frame:1,stage:'draw',outcome:'failed',gpuContextLost:true,rendererCrashed:false,browserDisconnected:false},
        {at:expect.any(String),frame:3,stage:'draw',outcome:'failed',rendererCrashed:false,browserDisconnected:false},
      ]));
    });
  } finally {
    await surface.close?.();
    vi.unstubAllEnvs();
    await rm(root,{recursive:true,force:true});
  }
});
it.skipIf(!chromiumBin.ok)('attributes an already pending page error to the page, not the next frame', async () => {
  const report = vi.fn();
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/solid`;
  const surface = await openRenderSurface(browser, origin, {projectId:'fixture',jobId:'test'},
    {width:32,height:32}, {frameMs:5000, diagnostic:report});
  const page = browser.contexts().at(-1)!.pages()[0]!;
  try {
    await surface.capture(0);
    expect(report).not.toHaveBeenCalled();
    const event = page.waitForEvent('pageerror');
    await page.evaluate(() => { setTimeout(() => { throw new Error('independent page error'); }, 0); });
    await event;
    await expect(surface.capture(1)).rejects.toThrow('independent page error');
    expect(report.mock.calls[0]?.[0]).toMatchObject({stage:'page',outcome:'failed'});
    expect(report.mock.calls[0]?.[0]).not.toHaveProperty('frame');
  } finally { await surface.close?.(); }
});
it.skipIf(!chromiumBin.ok)('does not log drawing as the cause when another export stage cancels the worker', async () => {
  if (!chromiumBin.ok) throw new Error('Chromium required');
  const report = vi.fn();
  const controller = new AbortController();
  const workers = chromiumExportWorker({executablePath:chromiumBin.bin,
    origin:`http://127.0.0.1:${(server.address() as AddressInfo).port}/stalls`,
    target:{projectId:'case',jobId:'job'}, resolution:{width:32,height:32}, limits:{diagnostic:report}});
  const worker = await workers.open(0,controller.signal);
  try {
    const capture = worker.surface.capture(11);
    const rejected = expect(capture).rejects.toThrow();
    controller.abort();
    await worker.close();
    await rejected;
    expect(report).not.toHaveBeenCalled();
  } finally { await worker.close(); }
});
it.skipIf(!chromiumBin.ok).each(['transient','persistent','cancel','unrelated','different-retry'] as const)(
  'bounds recovery of %s WebGL2 unavailability during export preparation', async condition => {
    if (!chromiumBin.ok) throw new Error('Chromium required');
    const fixture = condition==='unrelated' ? 'crashes' : 'webgl-prepare';
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${fixture}`;
    const controller = new AbortController();
    const owned: Browser[] = [];
    const launch = {attempts:1, launch:async (options: LaunchOptions)=>{
      if (owned.length===1 && condition==='different-retry')
        throw new Error("ENOENT: open 'C:/private-test/input.mov'");
      const disabled = owned.length===0 || condition==='persistent';
      const newBrowser = await chromium.launch({...options,args:[...(options.args??[]),...(disabled?['--disable-webgl']:[])]});
      owned.push(newBrowser);
      if (owned.length===2 && condition==='cancel') controller.abort();
      return newBrowser;
    }};
    const diagnostic = vi.fn();
    const workers = chromiumExportWorker({executablePath:chromiumBin.bin,origin, launch,
      target:{projectId:'case',jobId:'job'},resolution:{width:32,height:32},
      limits:{captureMode:'reference',readyMs:1500,diagnostic}});
    try {
      if (condition==='transient') {
        const worker = await workers.open(0,controller.signal);
        const clean = await openRenderSurface(browser,origin,{projectId:'case',jobId:'clean'},{width:32,height:32},{captureMode:'reference'});
        try {
          expect(await worker.surface.capture(0)).toEqual(await clean.capture(0));
          expect(owned).toHaveLength(2);
          expect(owned[0]!.isConnected()).toBe(false);
          expect(diagnostic).not.toHaveBeenCalled();
        } finally { await worker.close(); await clean.close?.(); }
      } else if (condition==='persistent') {
        await expect(workers.open(0,controller.signal)).rejects.toThrow('独自プレビューにはWebGL2が必要です');
        expect(owned).toHaveLength(2);
        expect(owned.every(instance=>!instance.isConnected())).toBe(true);
        expect(diagnostic).toHaveBeenCalledTimes(1);
      } else if (condition==='cancel') {
        const failure = await workers.open(0,controller.signal).catch((error:unknown)=>error);
        expect(failure).toBe(controller.signal.reason);
        expect(owned).toHaveLength(2);
        expect(diagnostic).not.toHaveBeenCalled();
      } else if (condition==='different-retry') {
        const failure = await workers.open(0,controller.signal).catch((error:Error)=>error);
        expect(failure).toBeInstanceOf(Error);
        expect(exportPublicError((failure as Error).message)).toBe('ファイルが見つかりません（input.mov）。');
        expect(diagnostic).toHaveBeenCalledExactlyOnceWith({stage:'prepare',outcome:'failed'});
      } else {
        await expect(workers.open(0,controller.signal)).rejects.toThrow('renderer exploded');
        expect(owned).toHaveLength(1);
      }
    } finally { await Promise.all(owned.map(instance=>instance.close())); }
  }, 20_000);

it.skipIf(!chromiumBin.ok)('does not restart after the first browser exceeds its close deadline',async()=>{
  if (!chromiumBin.ok) throw new Error('Chromium required');
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/webgl-prepare`;
  const owned: Browser[] = [];
  let releaseClose!: () => void;
  const pendingClose = new Promise<void>(resolve=>{releaseClose=resolve;});
  const launch={attempts:1,launch:async (options:LaunchOptions)=>{
    const first=owned.length===0;
    const instance=await chromium.launch({...options,args:[...(options.args??[]),...(first?['--disable-webgl']:[])]});
    if(first) vi.spyOn(instance,'close').mockReturnValueOnce(pendingClose);
    owned.push(instance);
    return instance;
  }};
  const diagnostic=vi.fn();
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>undefined);
  const workers=chromiumExportWorker({executablePath:chromiumBin.bin,origin,launch,closeMs:20,
    target:{projectId:'case',jobId:'job'},resolution:{width:32,height:32},
    limits:{captureMode:'reference',readyMs:5000,diagnostic}});
  try {
    const result=await workers.open(0,new AbortController().signal).catch((error:unknown)=>error);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('0.02 秒以内に終了しませんでした'));
    expect(owned).toHaveLength(1);
    expect(owned[0]!.isConnected()).toBe(true);
    expect(exportPublicError((result as Error).message)).toBe('独自プレビューにはWebGL2が必要です');
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith({stage:'prepare',outcome:'failed'});
  } finally {
    releaseClose();
    warn.mockRestore();
    await Promise.all(owned.map(instance=>instance.close()));
  }
},20_000);

it.skipIf(!chromiumBin.ok).each([[1,2],[2,1]])('reserves shared diagnostic slots for terminal frames in order %i, %i',async (first,second)=>{
  if (!chromiumBin.ok) throw new Error('Chromium required');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webgl-prepare`;
  const slots: Array<import('./exportDiagnostic').ExportDiagnostic> = [];
  const controller = new AbortController();
  const owned: Browser[] = [];
  const worker = (id: number) => {
    let attempt=0;
    const launch={attempts:1,launch:async (options:LaunchOptions)=>{
      const disable = attempt++===0;
      const instance=await chromium.launch({...options,args:[...(options.args??[]),...(disable?['--disable-webgl']:[])]});
      owned.push(instance);
      return instance;
    }};
    return chromiumExportWorker({executablePath:chromiumBin.bin,origin,launch,
      target:{projectId:'case',jobId:'job'},resolution:{width:32,height:32},
      limits:{captureMode:'reference', readyMs:5000,diagnostic:entry=>{if(slots.length<2) slots.push(entry);}}}).open(id,controller.signal);
  };
  try {
    const surfaces=await Promise.all([worker(0),worker(1)]);
    await expect(surfaces[first-1]!.surface.capture(first)).rejects.toThrow('terminal fixture failure');
    await expect(surfaces[second-1]!.surface.capture(second)).rejects.toThrow('terminal fixture failure');
    expect(slots.map(({stage,frame})=>({stage,frame}))).toEqual([
      {stage:'draw',frame:first+1},{stage:'draw',frame:second+1},
    ]);
  } finally { await Promise.all(owned.map(instance=>instance.close())); }
},20_000);
// The overlay export (trackRunner.ts) passes renderer settings in the page URL and requests alpha when needed.
// Without transparent the capture is the export's JPEG, which has no alpha.
it.skipIf(!chromiumBin.ok || !resolveFfmpegBin().ok)('passes renderer parameters and keeps alpha only when asked', async () => {
  const ffmpeg = resolveFfmpegBin(); if (!ffmpeg.ok) throw new Error(ffmpeg.message);
  const rgba = (image: Buffer) => execFileSync(ffmpeg.bin, ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: image });
  const pixel = (data: Buffer, x: number, y: number) => [...data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
  await expect(open('graphics')).rejects.toThrow('準備が 0.5 秒以内に終わりませんでした');
  // The 0.3 s frame limit belongs to the stalled-frame test. Chrome 157's first screenshot in a browser that still holds
  // the earlier tests' pages can wait about a second (measured 2026-11-12: 0.9–1.0 s once, then 20–40 ms).
  const frameMs = 10_000;
  const clear = rgba(await (await open('graphics', { params: { layers: 'graphics' }, transparent: true, frameMs })).capture(0));
  expect(pixel(clear, 2, 2)).toEqual([255, 0, 0, 255]);
  expect(pixel(clear, 30, 30)[3]).toBe(0);
  const opaque = rgba(await (await open('graphics', { params: { layers: 'graphics' }, frameMs })).capture(0));
  expect(pixel(opaque, 30, 30)[3]).toBe(255);
});

// The capture is a JPEG (exportIntermediate.test.ts); Playwright's own JPEG screenshot at the same quality goes through
// Chromium's same encoder, so the same pixels decode identically and the comparison stays exact.
it.skipIf(!chromiumBin.ok)('captures the current frame with the same pixels as the reference screenshot, including translucent blur and text',async()=>{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error(ffmpeg.message);
  const surface=await openRenderSurface(browser,`http://127.0.0.1:${(server.address() as AddressInfo).port}/paints`,
    {projectId:'case',jobId:'job'},{width:640,height:360});
  const page=browser.contexts().at(-1)!.pages()[0]!;
  const pixels=(png:Buffer)=>execFileSync(ffmpeg.bin,['-v','error','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:png,maxBuffer:4*1024*1024});
  let previous:Buffer|undefined;
  for(const frame of [0,1,2,17,3]){
    const actual=pixels(await surface.capture(frame));
    const expected=pixels(await page.screenshot({type:'jpeg',quality:EXPORT_JPEG_QUALITY}));
    expect(actual.equals(expected),`pixels differ at frame ${frame}`).toBe(true);
    if(previous)expect(actual.equals(previous),`stale frame ${frame}`).toBe(false);
    previous=actual;
  }
  await page.close();
});

// The JPEG against the PNG reference capture of the same frame: within the tolerance the audits use for preview
// against export (intermediateCompare.ts), while a 1-pixel shift of the same picture is far outside it.
it.skipIf(!chromiumBin.ok)('the JPEG capture keeps the PNG capture\'s luma and block colours; a shifted picture does not',async()=>{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error(ffmpeg.message);
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}/paints`;
  const reference=await openRenderSurface(browser,origin,{projectId:'case',jobId:'png'},{width:640,height:360},{captureMode:'reference'});
  const fast=await openRenderSurface(browser,origin,{projectId:'case',jobId:'jpeg'},{width:640,height:360});
  const rgba=(png:Buffer)=>execFileSync(ffmpeg.bin,['-v','error','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:png,maxBuffer:4*1024*1024});
  for(const frame of [0,3,17]){
    const png=rgba(await reference.capture(frame)),jpeg=await fast.capture(frame);
    const difference=intermediateDifference(ffmpeg.bin,png,640,360,jpeg);
    expect(intermediateMismatch(difference),`frame ${frame}`).toBeUndefined();
    // Presence: the JPEG holds this picture; its RGB is not equal (4:2:0), and a 1-pixel shift is caught.
    const shifted=Buffer.alloc(png.length);png.copy(shifted,4,0,png.length-4);
    expect(intermediateDifference(ffmpeg.bin,shifted.map((value,i)=>i%4===3?255:value),640,360,jpeg).lumaMax).toBeGreaterThan(30);
  }
  await reference.close?.();await fast.close?.();
});

// 2026-10-08: a long export's hidden browser window shrank midway (1676×1050). The fixed-size
// iframe kept drawing correctly, but every later capture was white beyond the window, and the
// export still completed. The frame must stay whole, and a page that shrank must be put back before it is captured.
// Since the Chrome 157 fix (2026-11-10) the surface fixes its viewport again on its capture session, and that override
// holds while the window alone shrinks (measured on 148 and 157): the page keeps the export size.
it.skipIf(!chromiumBin.ok)('keeps the whole frame when the browser window shrinks',async()=>{
  const ffmpeg=resolveFfmpegBin();if(!ffmpeg.ok)throw new Error(ffmpeg.message);
  const surface=await openRenderSurface(browser,`http://127.0.0.1:${(server.address() as AddressInfo).port}/paints`,
    {projectId:'case',jobId:'job'},{width:640,height:360});
  const page=browser.contexts().at(-1)!.pages()[0]!;
  const pixels=(png:Buffer)=>execFileSync(ffmpeg.bin,['-v','error','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:png,maxBuffer:4*1024*1024});
  const warn=vi.spyOn(console,'warn');
  try{
    const expected=pixels(await surface.capture(2));
    const cdp=await page.context().newCDPSession(page);
    const {windowId}=await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{width:500,height:300}});
    expect((await cdp.send('Browser.getWindowForTarget')).bounds.width,'the window did not shrink').toBe(500);
    expect(pixels(await surface.capture(2)).equals(expected),'the frame after the window shrank differs').toBe(true);
    expect(await page.evaluate(()=>[innerWidth,innerHeight])).toEqual([640,360]);
    expect(warn.mock.calls.filter(args=>String(args[0]).includes('縮んだので'))).toEqual([]);
  }finally{warn.mockRestore();}
  await page.close();
});

// The page itself shrinks only once that override is lost, as Chrome 157's first clipped capture lost Playwright's.
// Here another session switches the override to "follow the window" (0×0) after the window shrank. In this state the
// clipped capture alone already covers the clip (measured on 148 and 157), so the window bounds and the warning are
// what show the surface noticed the shrink and put the window back. A single colour read from PNG makes any row or
// column outside the page visible; the gradient page is not used because 148 rasterises its gradient 1–2 levels
// differently after this resize in about half the runs (measured 2026-11-10).
it.skipIf(!chromiumBin.ok)('restores a shrunken page before capturing, so the frame is not cut off',async()=>{
  const surface=await openRenderSurface(browser,`http://127.0.0.1:${(server.address() as AddressInfo).port}/solid`,
    {projectId:'case',jobId:'job'},{width:640,height:360});
  const page=browser.contexts().at(-1)!.pages()[0]!;
  const wrong=(image:Buffer)=>{const png=decodePngRgba(image);let count=0;
    for(let i=0;i<png.data.length;i+=4)if(png.data[i]!==200||png.data[i+1]!==20||png.data[i+2]!==120)count++;
    return {size:[png.width,png.height],wrong:count};};
  const warn=vi.spyOn(console,'warn');
  try{
    expect(wrong(await surface.capture(2,{format:'png'}))).toEqual({size:[640,360],wrong:0});
    const cdp=await page.context().newCDPSession(page);
    const {windowId}=await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds',{windowId,bounds:{width:500,height:300}});
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:0,height:0,deviceScaleFactor:0,mobile:false});
    expect(await page.evaluate(()=>[innerWidth,innerHeight]),'the page did not shrink').not.toEqual([640,360]);
    expect(wrong(await surface.capture(2,{format:'png'})),'the frame after the page shrank').toEqual({size:[640,360],wrong:0});
    expect(await page.evaluate(()=>[innerWidth,innerHeight])).toEqual([640,360]);
    expect((await cdp.send('Browser.getWindowForTarget')).bounds.width,'the window was not put back').toBeGreaterThanOrEqual(640);
    expect(warn.mock.calls.filter(args=>String(args[0]).includes('縮んだので'))).toHaveLength(1);
  }finally{warn.mockRestore();}
  await page.close();
});
