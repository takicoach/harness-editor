// @vitest-environment jsdom
import {beforeEach,expect,it} from 'vitest';
import {beginOp,bindOpRevision,markOp,markOpByRevision,noteOpDurationByRevision,noteOpRefetch,opTimingRecords,resetOpTimings,setOpServerTiming} from './opTiming';

beforeEach(()=>resetOpTimings());
const first=()=>opTimingRecords()[0]!;

it('records the browser marks in order and keeps the first completion time',()=>{
  beginOp('op-1');markOp('op-1','headers');markOp('op-1','body');
  bindOpRevision('op-1',7);markOpByRevision(7,'accept');markOpByRevision(7,'timeline');markOpByRevision(7,'scenePlan');markOpByRevision(7,'frame');
  const record=first();
  expect(record.executionId).toBe('op-1');expect(record.revision).toBe(7);
  const {headers,body,accept,timeline,scenePlan,frame}=record.marks;
  for(const value of [headers,body,accept,timeline,scenePlan,frame]) expect(value).toBeTypeOf('number');
  expect(headers!).toBeLessThanOrEqual(body!);expect(body!).toBeLessThanOrEqual(accept!);
  const seen=record.marks.timeline!;markOpByRevision(7,'timeline');
  expect(first().marks.timeline).toBe(seen);
});
it('takes the server phases from the Server-Timing header and ignores unknown ones',()=>{
  beginOp('op-2');setOpServerTiming('op-2','read;dur=12.3, apply;dur=45.0, state;dur=3.1, serialize;dur=20.9, cache;desc="x"');
  expect(first().server).toEqual({read:12.3,apply:45,state:3.1,serialize:20.9});
  setOpServerTiming('op-2',null);expect(first().server).toEqual({});
});
it('keeps only the latest 50 operations and exposes copies on window.__harnessOpTimings',()=>{
  for(let i=0;i<60;i++){beginOp(`op-${i}`);bindOpRevision(`op-${i}`,i);}
  const records=window.__harnessOpTimings!();
  expect(records).toHaveLength(50);expect(records[0]!.executionId).toBe('op-10');
  records[0]!.marks.frame=1;expect(first().marks.frame).toBeUndefined();
  markOpByRevision(3,'frame');expect(opTimingRecords().some(r=>r.revision===3)).toBe(false);
});
it('notes a duration once per revision',()=>{
  beginOp('op-3');bindOpRevision('op-3',4);noteOpDurationByRevision(4,'scenePlanBuild',88);noteOpDurationByRevision(4,'scenePlanBuild',5);
  expect(first().durations).toEqual({scenePlanBuild:88});
});
it('ignores marks for unknown executions and revisions',()=>{
  markOp('nobody','headers');markOpByRevision(99,'frame');setOpServerTiming('nobody','read;dur=1');
  expect(opTimingRecords()).toEqual([]);
});
it('counts a full document refetch per execution (local apply and response hash disagreed)',()=>{
  beginOp('op-4');beginOp('op-5');noteOpRefetch('op-4');
  const [refetched,direct]=opTimingRecords();
  expect(refetched!.counts.documentRefetch).toBe(1);expect(direct!.counts.documentRefetch).toBeUndefined();
  noteOpRefetch('nobody');expect(opTimingRecords()).toHaveLength(2);
});
