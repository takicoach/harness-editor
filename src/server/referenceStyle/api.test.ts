import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,utimesSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {handleReferenceStyleApi} from './api';
import {StyleMeasurements} from './measure';
import {makeReferenceVideo} from './testVideo';

let root='',server:Server,base='',video='',sha='';
beforeAll(async()=>{
  root=mkdtempSync(join(tmpdir(),'style-api-'));mkdirSync(join(root,'case'));video=makeReferenceVideo(join(root,'ref.mp4'));
  sha=createHash('sha256').update(readFileSync(video)).digest('hex');
  const measurements=new StyleMeasurements();
  server=createServer((req,res)=>{void handleReferenceStyleApi(req,res,new URL(req.url!,'http://local'),root,measurements).then(done=>{if(!done){res.statusCode=404;res.end();}});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
},30_000);
afterAll(async()=>{await new Promise(resolve=>server.close(resolve));rmSync(root,{recursive:true,force:true});});
const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

it('walks start → select → manual → save and lists the style; frames are gone afterwards',async()=>{
  expect(await (await fetch(base+'/api/styles')).json()).toEqual({styles:[]});
  expect((await post('/api/styles/measure/start',{projectId:'case',path:video,expectedSha256:sha,rightsConfirmed:false,area:'bottom'})).status).toBe(400);
  const started=await (await post('/api/styles/measure/start',{projectId:'case',path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom'})).json();
  const frame=await fetch(`${base}/api/styles/measure/frame?measureId=${started.measureId}&index=0`);
  expect(frame.headers.get('content-type')).toBe('image/jpeg');
  expect(new Uint8Array(await frame.arrayBuffer()).slice(0,2)).toEqual(new Uint8Array([0xff,0xd8]));
  expect((await fetch(`${base}/api/styles/measure/frame?measureId=${started.measureId}`)).status).toBe(400);
  expect((await post('/api/styles/measure/select',{measureId:started.measureId,indices:[0,1,2,3,4,5,6,7]})).status).toBe(200);
  const manual=await (await post('/api/styles/measure/manual',{measureId:started.measureId,values:{color:'#ffdc00',bottomRatio:0.1}})).json();
  expect(manual.phase).toBe('observed');
  const saved=await (await post('/api/styles/measure/save',{measureId:started.measureId,name:'手入れ風',fields:['color','bottomRatio']})).json();
  expect(saved).toMatchObject({name:'手入れ風',approved:{color:'#ffdc00',bottomRatio:0.1}});
  expect((await (await fetch(base+'/api/styles')).json()).styles).toHaveLength(1);
  expect((await fetch(`${base}/api/styles/measure/frame?measureId=${started.measureId}&index=0`)).status).toBe(404);
},30_000);
it('rejects unknown routes, wrong methods, malformed bodies and the project root as a project',async()=>{
  expect((await fetch(base+'/api/styles/nope')).status).toBe(404);
  expect((await fetch(base+'/api/styles/measure/start')).status).toBe(405);
  expect((await post('/api/styles/measure/cancel',null)).status).toBe(400);
  expect((await post('/api/styles/measure/start',{projectId:'.',path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom'})).status).toBe(404);
  expect((await post('/api/styles/measure/start',{projectId:'case',path:video,expectedSha256:sha,rightsConfirmed:true,area:'toString'})).status).toBe(400);
});
it('a linked cache folder answers with a plain message (409), not a raw server error',async()=>{
  const outside=mkdtempSync(join(tmpdir(),'style-api-out-'));
  try{
    mkdirSync(join(root,'linked','.harness','cache'),{recursive:true});symlinkSync(outside,join(root,'linked','.harness','cache','style-measure'));
    const reply=await post('/api/styles/measure/start',{projectId:'linked',path:video,expectedSha256:sha,rightsConfirmed:true,area:'bottom'});
    expect(reply.status).toBe(409);
    expect(await reply.json()).toMatchObject({reason:'CACHE_LINKED',error:expect.stringContaining('リンク')});
  }finally{rmSync(outside,{recursive:true,force:true});}
});
it('the first styles request sweeps leftover frames of every project in the root',async()=>{
  const sweepRoot=mkdtempSync(join(tmpdir(),'style-api-sweep-'));
  try{
    const stale=join(sweepRoot,'case','.harness','cache','style-measure','5'.repeat(32));mkdirSync(stale,{recursive:true});utimesSync(stale,new Date(0),new Date(0));
    const measurements=new StyleMeasurements(),local=createServer((req,res)=>{void handleReferenceStyleApi(req,res,new URL(req.url!,'http://local'),sweepRoot,measurements);});
    await new Promise<void>(resolve=>local.listen(0,'127.0.0.1',resolve));
    try{
      expect((await fetch(`http://127.0.0.1:${(local.address() as AddressInfo).port}/api/styles`)).status).toBe(200);
      await vi.waitFor(()=>expect(existsSync(stale)).toBe(false));
    }finally{await new Promise(resolve=>local.close(resolve));}
  }finally{rmSync(sweepRoot,{recursive:true,force:true});}
});
