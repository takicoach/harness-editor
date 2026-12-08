import {chromium} from 'playwright-core';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {resolveNativeChromiumBin} from '../../server/resolveNativeChromium';

const chrome=resolveNativeChromiumBin();
if(!chrome.ok&&process.env.HARNESS_REQUIRE_CAPTURE_E2E==='1')throw new Error(chrome.message);

it.skipIf(!chrome.ok)('renders identity and active curves and HSL in WebGL, including after context restoration',async()=>{
  if(!chrome.ok)throw new Error(chrome.message);
  const server=await createServer({configFile:false,appType:'custom',server:{host:'127.0.0.1',port:0,hmr:false,open:false}});
  server.middlewares.use('/color-audit',(_req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<!doctype html><html lang="ja"><title>色の検査</title><script type="module">
      import {NativeCompositor} from '/src/preview/native/compositor.ts';
      window.stage9Compositor=NativeCompositor;
    </script></html>`);
  });
  await server.listen();
  const address=server.httpServer?.address();
  if(!address||typeof address==='string')throw new Error('色の検査用サーバーがありません');
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:chrome.bin});
    const page=await browser.newPage();
    const messages:string[]=[];
    page.on('console',message=>{if(message.type()==='warning'||message.type()==='error')messages.push(message.text());});
    await page.goto(`http://127.0.0.1:${address.port}/color-audit`);
    await page.waitForFunction('!!window.stage9Compositor');
    const result=await page.evaluate(async()=>{
      const {stage9Compositor:NativeCompositor}=window as typeof window&{stage9Compositor:typeof import('../../preview/native/compositor').NativeCompositor};
      const media=document.createElement('canvas'),output=document.createElement('canvas');
      media.width=output.width=2;media.height=output.height=2;
      const pixels=media.getContext('2d')!;
      pixels.fillStyle='#ff0000';pixels.fillRect(0,0,1,2);
      pixels.fillStyle='#0000ff';pixels.fillRect(1,0,1,2);
      const compositor=new NativeCompositor(output);
      const gl=output.getContext('webgl2')!;
      const layer={id:'test',source:media,x:0,y:0,width:2,height:2};
      const grade={brightness:0,contrast:0,saturation:0,temperature:0};
      const identity={red:[{x:0,y:0},{x:100,y:100}]};
      const curves={red:[{x:0,y:0},{x:100,y:70}]};
      const zero={hue:0,radius:25,saturation:0,lightness:0};
      const selectiveHsl={...zero,lightness:-20};
      const samples=[];
      for(const settings of [undefined,{...grade,curves:identity},{...grade,selectiveHsl:zero},
        {...grade,curves},{...grade,selectiveHsl},{...grade,curves,selectiveHsl}]){
        compositor.render([{...layer,grade:settings}]);
        samples.push(Array.from(compositor.readPixels().slice(0,8)));
      }
      const extension=gl.getExtension('WEBGL_lose_context');
      if(!extension)throw new Error('描画コンテキストを復帰させる検査ができません');
      const lost=new Promise<Event>(resolve=>output.addEventListener('webglcontextlost',resolve,{once:true}));
      extension.loseContext();
      if(!(await lost).defaultPrevented)throw new Error('描画コンテキストが復帰できません');
      const restored=new Promise<void>(resolve=>output.addEventListener('webglcontextrestored',()=>resolve(),{once:true}));
      // Chrome enables restoration when dispatch of the loss event has returned.
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      extension.restoreContext();
      await Promise.race([restored,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('描画コンテキストが復帰しませんでした')),5000))]);
      compositor.render([{...layer,grade:{...grade,curves,selectiveHsl}}]);
      const recovered=Array.from(compositor.readPixels().slice(0,8));
      compositor.render([{...layer,chromaKey:{color:'#ff0000',tolerance:5,feather:9}}],[0,0,0],0);
      const keyed=Array.from(compositor.readPixels().slice(0,8));
      pixels.fillStyle='#cc0000';pixels.fillRect(0,0,1,2);
      compositor.render([{...layer,chromaKey:{color:'#ff0000',tolerance:5,feather:13}}],[0,0,0],0);
      const featheredAlpha=compositor.readPixels()[3]!;
      compositor.render([layer],[0,0,0],0);
      const cleared=Array.from(compositor.readPixels().slice(0,8));
      compositor.dispose();
      return {samples,recovered,keyed,featheredAlpha,cleared};
    }).catch(error=>{throw new Error(messages.join('\n'),{cause:error});});
    const [normal,identity,zero,curve,hsl,both]=result.samples;
    expect(normal).toEqual([255,0,0,255,0,0,255,255]);
    expect(identity).toEqual(normal);
    expect(zero).toEqual(normal);
    for(const [sample,red] of [[curve,179],[hsl,153],[both,77]] as const){
      expect(Math.abs(sample![0]!-red)).toBeLessThanOrEqual(1);
      expect(sample!.slice(1)).toEqual(normal!.slice(1));
    }
    expect(result.recovered).toEqual(both);
    expect(result.keyed).toEqual([0,0,0,0,0,0,255,255]);
    expect(Math.abs(result.featheredAlpha-129)).toBeLessThanOrEqual(1);
    expect(result.cleared).toEqual([204,0,0,255,0,0,255,255]);
  }finally{await browser?.close();await server.close();}
},30000);
