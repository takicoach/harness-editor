import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { applySequenceCommand } from '../../core/sequence/commands';
import { fixture } from '../../core/sequence/fixtures';
import { rational as r } from '../../core/sequence/time';
import { planTransition } from '../../core/sequence/transitions';
import { clipSpeedEdit, NativeClipSpeedDialog } from './NativeClipSpeedDialog';

function withTransition(reverse: boolean) {
  let doc = fixture();
  const first = doc.clips.find(c => c.id === 'video')!;
  first.durationFrames = 150; first.clock.duration = r(150);
  doc.clips.push({ ...structuredClone(first), id: 'video2', name: '映像2', startFrame: 150, linkGroupId: undefined,
    clock: { offset: r(0), rate: r(1), duration: r(150) }, content: { kind: 'video', assetId: 'source', streamIndex: 0, sourceIn: r(20), rate: r(1) } });
  doc.clips = doc.clips.filter(c => c.id !== 'telop' && c.id !== 'audio');
  if (reverse) doc = applySequenceCommand(doc, { type: 'set-media-direction', clipId: 'video2', reverse: true });
  const plan = planTransition(doc, 'join:v1:video:video2', 'crossfade', 20);
  if (!('transition' in plan)) throw new Error('plan');
  return applySequenceCommand(doc, { type: 'set-transition', joinKey: 'join:v1:video:video2', transition: plan.transition });
}
const inputs = (reverse: boolean) => {
  const doc = withTransition(reverse), clip = doc.clips.find(c => c.id === 'video2')!;
  const edit = clipSpeedEdit(doc, clip, new Set())!;
  const out = renderToStaticMarkup(<NativeClipSpeedDialog clip={clip} fps={30} edit={edit} onClose={() => {}} onSave={async () => true} />);
  return { out, tags: out.match(/<input[^>]*>/g) ?? [] };
};

describe('速度と長さの窓: 転換があるクリップ', () => {
  it('逆再生のクリップでは速度・長さの欄が無効になり、理由が出る。逆再生の切り替えは出来る', () => {
    const { out, tags } = inputs(true);
    expect(out).toContain('転換があるクリップは、速度と長さを変えられません');
    expect(tags.filter(t => t.includes('decimal')).every(t => t.includes('disabled'))).toBe(true);
    expect(tags.find(t => t.includes('checkbox'))).not.toContain('disabled');
  });
});
