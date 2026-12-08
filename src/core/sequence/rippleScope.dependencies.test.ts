import {describe,expect,it} from 'vitest';
import {F0,F4,scopedCut} from './rippleScope.fixture';
import {parseSequence,serializeSequence} from './validate';
import {validateSequenceDocument} from './validate';

describe('scoped source caption dependencies',()=>{
  it.each([['t'],['a']])('rejects incompatible protected/provider sides %j before changing input',id=>{
    const doc=F0(),before=structuredClone(doc),bytes=serializeSequence(doc);
    expect(()=>scopedCut(doc,30,60,[id])).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY',targets:['t1','a1']}));
    expect(doc).toEqual(before);expect(serializeSequence(doc)).toBe(bytes);expect(doc.cutArchive).toBeUndefined();
  });
  it.each([[80,90],[90,100]])('keeps protected caption in original provider ID when only its later tail splits %i..%i',(start,end)=>{
    const doc=F0(),bytes=serializeSequence(doc),next=scopedCut(doc,start,end,['t']);
    expect(next.clips.find(c=>c.id==='t1')).toEqual(doc.clips.find(c=>c.id==='t1'));
    expect(next.clips.find(c=>c.id==='a1')!.durationFrames).toBe(start);
    validateSequenceDocument(next);expect(parseSequence(serializeSequence(next))).toEqual(next);expect(serializeSequence(doc)).toBe(bytes);
  });
  it.each([[79,90],[0,10],[20,80]])('rejects window cuts or non-original provider placement %i..%i',(start,end)=>{
    const doc=F0(),bytes=serializeSequence(doc);expect(()=>scopedCut(doc,start,end,['t'])).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));expect(serializeSequence(doc)).toBe(bytes);
  });
  it('allows unchanged editable caption outside the cut with its protected provider',()=>{
    const doc=F0(),next=scopedCut(doc,90,100,['a']);expect(next.clips.find(c=>c.id==='t1')).toEqual(doc.clips.find(c=>c.id==='t1'));validateSequenceDocument(next);
  });
  it('rejects a structural speed rewrite of the protected provider atomically',()=>{
    const doc=F4(),before=structuredClone(doc),bytes=serializeSequence(doc);
    expect(()=>scopedCut(doc,10,20,['v'])).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY'}));
    expect(doc).toEqual(before);expect(serializeSequence(doc)).toBe(bytes);
  });
  it('rejects only a saved caption fragment that cannot close over an excluded protected provider',()=>{
    const doc=F0(),before=structuredClone(doc),bytes=serializeSequence(doc);
    expect(()=>scopedCut(doc,20,80,['a'])).toThrow(expect.objectContaining({code:'PROTECTED_DEPENDENCY',targets:['t1','a1']}));
    expect(doc).toEqual(before);expect(serializeSequence(doc)).toBe(bytes);
  });
  it('does not archive protected providers, even when their unchanged caption lies outside the saved band',()=>{
    const doc=F0(),next=scopedCut(doc,90,100,['a']);
    expect(next.cutArchive!.entries.flatMap(e=>e.clips).some(c=>c.trackId==='a')).toBe(false);
    expect(next.clips.find(c=>c.id==='t1')).toEqual(doc.clips.find(c=>c.id==='t1'));validateSequenceDocument(next);
  });
});
