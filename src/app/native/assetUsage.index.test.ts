import {afterEach,expect,it,vi} from 'vitest';
import {assetUsage,assetUsages} from './assetUsage';
import {fixture} from '../../core/sequence/fixtures';
import type {SequenceClip,SequenceDocument} from '../../core/sequence/model';

// 第2弾 ステップ11: 素材使用数の一括集計 assetUsages は、全素材について assetUsage(doc,id) と同じ結果を、
// クリップ索引を 1 回作って求める（以前は参照ごとに doc.clips を線形探索: 実案件 2,039 クリップで 29 ms）。
/** fixture にカット履歴（旧クリップ 2 本）と、素材を 2 本ずつ使う追加クリップを足した文書。 */
function document():SequenceDocument{
  const base=fixture();
  const video=base.clips.find(c=>c.content.kind==='video')!,audio=base.clips.find(c=>c.content.kind==='audio')!;
  const more:SequenceClip[]=[{...video,id:'video-2',name:'映像2',startFrame:500},{...audio,id:'audio-2',name:'音声2',startFrame:500}];
  const archived:SequenceClip[]=[{...video,id:'archived-1',name:'切った映像'},{...audio,id:'archived-2',name:'切った音声'}];
  return {...base,clips:[...base.clips,...more],cutArchive:{entries:[{id:'cut-1',clips:archived}]}} as unknown as SequenceDocument;
}
afterEach(()=>vi.restoreAllMocks());

it('matches assetUsage for every asset (and an unknown one) on a document with timeline and cut-archive references',()=>{
  const doc=document(),ids=[...doc.assets.map(a=>a.id),'no-such-asset'];
  const all=assetUsages(doc,ids);
  expect([...all.keys()]).toStrictEqual(ids);
  for(const id of ids)expect(all.get(id),id).toStrictEqual(assetUsage(doc,id));
  expect(all.get('no-such-asset')).toStrictEqual({count:0,places:[],action:'先にタイムラインから外してください。'});
  expect(ids.some(id=>all.get(id)!.count>0)).toBe(true);
});
it('defaults to every asset of the document',()=>{
  const doc=document();
  expect([...assetUsages(doc).keys()]).toStrictEqual(doc.assets.map(a=>a.id));
});
it('never searches doc.clips with Array.prototype.find: one index instead of a scan per reference',()=>{
  const doc=document(),find=vi.spyOn(Array.prototype,'find');
  assetUsages(doc);
  expect(find.mock.contexts.filter(context=>context===doc.clips)).toHaveLength(0);
});
