/** @vitest-environment jsdom */
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {SlidesImportNotice} from './SlidesImportNotice';
import type {NativeSession} from '../api';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('再生中に「再生位置に置く」を押すと、渡された frame ではなく押した時の今の位置（readFrame）に置く',async()=>{
  const record={importId:'imp-1',placed:false,slides:{projectId:'deck',revision:3},pages:[{}]};
  const bodies:unknown[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
    if(String(url).startsWith('/api/slides-imports/place')){bodies.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({record:{...record,placed:true},state:session}),{status:200,headers:{'Content-Type':'application/json'}});}
    return new Response(JSON.stringify({imports:[record]}),{status:200,headers:{'Content-Type':'application/json'}});
  }));
  const session={sessionId:'s',document:{revision:4,sequenceEndFrame:900}} as unknown as NativeSession;
  const accept=vi.fn();
  const view=render(<SlidesImportNotice projectId="p" frame={10} readFrame={()=>321.4} busy={false} read={()=>session} accept={accept}/>);
  const button=await view.findByRole('button',{name:'再生位置に置く'});
  await act(async()=>{fireEvent.click(button);});
  await waitFor(()=>expect(accept).toHaveBeenCalled());
  expect(bodies[0]).toMatchObject({importId:'imp-1',at:321});
});
