import { expect, it } from 'vitest';
import { planInsertClipCopies } from '../editing/clipTransfers';
import { labDocument, throughServer, withV2 } from '../editing/__fixtures__/lab';
import { planMoveToNeighborTrack } from './trackTools';

it('applies paste and a track move in a server batch after registering a clipboard asset',()=>{
  const doc=withV2(labDocument());
  const asset={...doc.assets[1]!,id:'clipboard-media',file:'public/clipboard.mp4',fingerprint:'lab-clipboard'};
  const source={...doc.clips.find(clip=>clip.id==='b-v')!,durationFrames:300};
  if(source.content.kind!=='video')throw new Error('映像の試験データが必要です');
  source.content={...source.content,assetId:asset.id};
  const paste=planInsertClipCopies(doc,[source],300,new Set(),()=> 'clipboard-clip');
  if('notice' in paste)throw new Error(paste.notice);
  const run=throughServer(doc,paste.command,[{type:'register-assets',assets:[asset]}]);
  expect(run.after.clips.find(clip=>clip.id==='clipboard-clip')?.content).toMatchObject({assetId:asset.id});
  expect(run.restoredByOneUndo).toBe(true);
  const nextAsset={...asset,id:'next-asset',file:'public/next.mp4',fingerprint:'lab-next'};
  const toV2=planMoveToNeighborTrack(run.after,['clipboard-clip'],-1,new Set());
  if(!toV2 || 'notice' in toV2)throw new Error(toV2?.notice ?? '移動を計画できません');
  const moved=throughServer(run.after,toV2.command,[{type:'register-assets',assets:[nextAsset]}]);
  expect(moved.after.clips.find(clip=>clip.id==='clipboard-clip')?.trackId).toBe('v2');
  expect(moved.restoredByOneUndo).toBe(true);
});
