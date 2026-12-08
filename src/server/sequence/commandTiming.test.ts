import {expect,it} from 'vitest';
import {COMMAND_TIMING_KEYS,parseServerTiming,serverTimingHeader,timed,type CommandTiming} from './commandTiming';

// 第2弾 ステップ35: Server-Timing の整形と解析。body・total を含む 6 工程を宣言順に載せ、不明な工程は読み飛ばす。
it('formats every known stage in declaration order with one decimal and parses the header back',()=>{
  const timing:CommandTiming={read:1.25,apply:2,state:0.5,serialize:0.75,body:3.125,total:8};
  const header=serverTimingHeader(timing);
  expect(COMMAND_TIMING_KEYS).toStrictEqual(['read','apply','state','serialize','body','total']);
  expect(header).toBe('read;dur=1.3, apply;dur=2.0, state;dur=0.5, serialize;dur=0.8, body;dur=3.1, total;dur=8.0');
  expect(parseServerTiming(header)).toStrictEqual({read:1.3,apply:2,state:0.5,serialize:0.8,body:3.1,total:8});
});
it('omits stages that were not measured and ignores unknown or malformed stages when parsing',()=>{
  expect(serverTimingHeader({apply:1.04,total:Number.NaN})).toBe('apply;dur=1.0');
  expect(parseServerTiming('cache;desc=hit, apply;dur=2.5, body;dur=abc, total;dur=9')).toStrictEqual({apply:2.5,total:9});
  expect(parseServerTiming(null)).toStrictEqual({});
});
it('timed adds up repeated stages and passes the result through',()=>{
  const timing:CommandTiming={};
  expect(timed(timing,'body',()=>'x')).toBe('x');expect(timed(timing,'body',()=>'y')).toBe('y');
  expect(timing.body).toBeTypeOf('number');expect(timed(undefined,'total',()=>7)).toBe(7);
});
