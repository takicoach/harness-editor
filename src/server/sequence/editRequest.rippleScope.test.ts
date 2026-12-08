import {describe,expect,it} from 'vitest';
import {editRequest} from './editRequest';
const body=(command:unknown)=>({sessionId:'s',executionId:'e',expectedRevision:0,command});
const cut={type:'ripple-delete',startFrame:30,endFrame:60};
const trim={type:'trim',clipId:'clip',edge:'end',frame:30,ripple:true};
describe('HTTP ripple scope input',()=>{
  it.each([cut,trim])('accepts UI scope and retains the original command %j',command=>{
    for(const scope of [undefined,[],['bgm'],['unknown-live-id']]){
      const input={...command,...(scope===undefined?{}:{preserveTrackIds:scope})};
      expect(editRequest(body(input)).command).toBe(input);
    }
  });
  it.each([null,'bgm',{},['bgm','bgm'],[1],[''],['bad/id'],['a'.repeat(129)],Array(10001).fill('v'),Array(1)].map(value=>[value]))('rejects malformed scope case %#',scope=>{
    for(const command of [cut,trim])expect(()=>editRequest(body({...command,preserveTrackIds:scope}))).toThrow(expect.objectContaining({status:400}));
  });
  it('rejects scope on ordinary trim and other commands even when empty',()=>{
    for(const command of [{...trim,ripple:false},{type:'trim',clipId:'clip',edge:'end',frame:30},{type:'delete',clipIds:['clip']},{type:'restore-cut',entryId:'cut'}])
      expect(()=>editRequest(body({...command,preserveTrackIds:[]}))).toThrow();
  });
  it('validates each batch leaf and keeps the existing 50-leaf budget',()=>{
    const scoped={...cut,preserveTrackIds:['bgm']};
    expect(editRequest(body({type:'batch',commands:Array(50).fill(scoped)})).command.type).toBe('batch');
    expect(()=>editRequest(body({type:'batch',commands:[{type:'batch',commands:Array(25).fill(scoped)},{type:'batch',commands:Array(26).fill(scoped)}]}))).toThrow('まとめる編集操作が多すぎます');
    expect(()=>editRequest(body({type:'batch',commands:[scoped,{...trim,preserveTrackIds:null}]}))).toThrow();
  });
});
