import {afterEach,expect,it} from 'vitest';
import {startCliTestServer,type CliTestServer} from './testServer';
import {StyleMeasureError} from '../referenceStyle/errors';

let server:CliTestServer|undefined;afterEach(async()=>{await server?.close();server=undefined;});
const id='a'.repeat(32);
it('style frames / observe / list / show reach the style port with the measure id',async()=>{
  const seen:unknown[]=[];
  server=await startCliTestServer({style:{
    frames:measureId=>({measureId,frames:[{index:0,path:'/p/f0.jpg'}]}),
    observe:async(measureId,observation)=>{seen.push([measureId,observation]);return {adopted:['color'],notAdopted:[]};},
    list:async()=>({styles:[]}),
    show:async styleId=>{throw new StyleMeasureError('STYLE_NOT_FOUND',`無い: ${styleId}`,'style list で確かめる');},
  }});
  expect(await server.call(`style/frames/${id}`,{args:{}})).toMatchObject({status:200,json:{measureId:id}});
  expect((await server.call('style/frames/xyz',{args:{}})).status).toBeGreaterThanOrEqual(400);
  expect(await server.call(`style/observe/${id}`,{args:{},input:{schemaVersion:'x'}})).toMatchObject({status:200,json:{adopted:['color']}});
  expect(seen).toEqual([[id,{schemaVersion:'x'}]]);
  expect(await server.call('style/list',{args:{}})).toMatchObject({status:200,json:{styles:[]}});
  expect((await server.call('style/show',{args:{styleId:'s-20261203-abcdef'}})).json).toMatchObject({error:{code:'STYLE_NOT_FOUND',recovery:'style list で確かめる'}});
});
