import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SequenceDocument } from '../../core/sequence/model';
import { sendApiError } from '../http';
import { handleSequenceApi } from './api';
import type { SequenceService } from './service';
import { sequenceExports } from './exports';

const mock = vi.hoisted(() => ({
  launch: vi.fn(),
  close: vi.fn<() => Promise<void>>(),
  openDrawingFrame: vi.fn(),
}));
vi.mock('playwright-core', () => ({chromium:{launch:mock.launch}}));
vi.mock('../resolveNativeChromium', () => ({resolveNativeChromiumBin:()=>({ok:true,bin:'test-chromium'})}));
vi.mock('./exportRunner', async importOriginal => ({
  ...await importOriginal<typeof import('./exportRunner')>(),
  openDrawingFrame: mock.openDrawingFrame,
}));

const document: SequenceDocument = {
  schemaVersion:2,id:'still',name:'PNG',revision:7,fps:{num:30,den:1},resolution:{width:320,height:180},
  background:'#000000',sequenceEndFrame:60,assets:[],tracks:[],clips:[],transitions:[],transcripts:[],
  ducking:{enabled:false,strength:'mid'},
};
let root: string, server: Server, origin: string;

beforeEach(async () => {
  vi.stubEnv('SME_MAX_HEAVY_JOBS', '4');
  mock.launch.mockReset().mockResolvedValue({close:mock.close});
  mock.openDrawingFrame.mockReset();
  mock.close.mockReset().mockResolvedValue(undefined);
  root = await mkdtemp(join(tmpdir(),'harness-still-'));
  await mkdir(join(root,'case'));
  const sessions = {open:()=>({sessionId:'current',document})} as unknown as SequenceService;
  server = createServer((req,res) => {
    void handleSequenceApi(req,res,new URL(req.url!,'http://localhost'),root,sessions).catch(error => {
      if (!res.destroyed) sendApiError(res,error);
    });
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(root,{recursive:true,force:true});
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const post = (overrides = {}, signal?: AbortSignal) => fetch(origin+'/api/sequence/still?id=case',{
  method:'POST',headers:{'Content-Type':'application/json'},signal,
  body:JSON.stringify({sessionId:'current',revision:7,frame:2,bypass:false,...overrides}),
});
const png = Buffer.from([137,80,78,71,13,10,26,10]);
const surface = () => ({
  page:{screenshot:vi.fn(async()=>png)},drawing:{evaluate:vi.fn(async()=>undefined)},
});

it('returns 409 for a stale revision or session before launching Chromium', async () => {
  expect((await post({revision:6})).status).toBe(409);
  expect((await post({sessionId:'old'})).status).toBe(409);
  expect(mock.launch).not.toHaveBeenCalled();
});

it('returns 400 for frames outside [0, end) before launching Chromium', async () => {
  expect((await post({frame:-1})).status).toBe(400);
  expect((await post({frame:60})).status).toBe(400);
  expect(mock.launch).not.toHaveBeenCalled();
});

it('returns 429 when other heavy work fills the shared gate', async () => {
  vi.spyOn(sequenceExports,'activeCount').mockReturnValue(4);
  expect((await post()).status).toBe(429);
  expect(mock.launch).not.toHaveBeenCalled();
});

it('rejects a second concurrent still with 429 even when the shared gate has room, then releases the slot', async () => {
  let reportDrawing!: () => void;
  const drawing = new Promise<void>(resolve=>{reportDrawing=resolve;});
  let finish!: (value: ReturnType<typeof surface>) => void;
  mock.openDrawingFrame.mockImplementationOnce(() => {
    reportDrawing();
    return new Promise<ReturnType<typeof surface>>(resolve=>{finish=resolve;});
  }).mockResolvedValue(surface());
  const first = post();
  await drawing;
  try {
    expect((await post()).status).toBe(429);
    expect(mock.launch).toHaveBeenCalledTimes(1);
  } finally {
    finish(surface());
    await (await first).arrayBuffer();
  }
  const next = await post();
  expect(next.status).toBe(200);
  expect(next.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await next.arrayBuffer())).toEqual(png);
});

it('closes Chromium on client abort and releases the still slot', async () => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => {entered=resolve;});
  mock.openDrawingFrame.mockImplementationOnce(() => new Promise((_resolve,reject) => {
    mock.close.mockImplementationOnce(async () => {reject(new Error('browser closed'));});
    entered();
  })).mockResolvedValue(surface());
  const controller = new AbortController();
  const request = post({},controller.signal);
  const aborted = expect(request).rejects.toHaveProperty('name','AbortError');
  await started;
  controller.abort();
  await aborted;
  await vi.waitFor(() => expect(mock.close).toHaveBeenCalledTimes(1));
  const later = await post();
  expect(later.status).toBe(200);
  await later.arrayBuffer();
});
