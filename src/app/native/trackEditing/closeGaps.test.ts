import {describe, expect, it} from 'vitest';
import {throughServer, labDocument, layout, withV2} from './__fixtures__/lab';
import {clipEnd} from '../../../core/sequence/model';
import {applySequenceCommand} from '../../../core/sequence/commands';
import * as edits from './closeGaps';
const {planCloseGaps} = edits;

function spacedDocument() {
  const doc = labDocument();
  for (const clip of doc.clips) clip.startFrame += clip.startFrame === 0 ? 100 : 400;
  doc.sequenceEndFrame = 2900;
  return doc;
}

describe('全トラックに共通する隙間を詰める', () => {
  it('別の段に素材がある部分と前後の余白を保ち、複数の隙間を一度で詰めて元に戻せる', () => {
    const doc = withV2(spacedDocument());
    const overlay = doc.clips.find(clip => clip.id === 'overlay')!;
    overlay.startFrame = 1370;
    overlay.durationFrames = 100;
    overlay.clock.duration = {num:100,den:1};
    const plan = planCloseGaps(doc, new Set());
    expect(plan).toEqual({command:{type:'batch',commands:[
      {type:'ripple-delete',startFrame:1470,endFrame:1600},
      {type:'ripple-delete',startFrame:1300,endFrame:1370},
    ]},seekTo:1300});
    if (!plan || 'notice' in plan) throw new Error('詰める命令がありません');
    const {after, restoredByOneUndo} = throughServer(doc, plan.command);
    expect(layout(after, 'v1')).toEqual([[100, 1300, 0], [1400, 2600, 0]]);
    expect(layout(after, 'a1')).toEqual(layout(after, 'v1'));
    expect(layout(after, 'v2')).toEqual([[1300, 1400, 0]]);
    expect(after.sequenceEndFrame - Math.max(...after.clips.map(clipEnd))).toBe(100);
    expect(restoredByOneUndo).toBe(true);
  });

  it('後ろが動くロック中の段があれば拒否し、隙間が無ければ命令を出さない', () => {
    expect(planCloseGaps(spacedDocument(), new Set(['a1']))).toEqual({notice:expect.stringContaining('ロック')});
    expect(planCloseGaps(labDocument(), new Set())).toBeNull();
  });

  it.each(['leading', 'trailing'] as const)('明示した端の余白だけを詰めてリンクと素材範囲を保ち、1回で戻せる（%s）', edge => {
    const doc = spacedDocument();
    const plan = edits.planCloseEdgeGap(doc, edge, new Set());
    if (!plan || 'notice' in plan) throw new Error('詰める命令がありません');
    const {after, restoredByOneUndo} = throughServer(doc, plan.command);
    expect(after.sequenceEndFrame).toBe(2800);
    expect(after.clips).toEqual(doc.clips.map(clip => ({...clip, startFrame: clip.startFrame - (edge === 'leading' ? 100 : 0)})));
    expect(restoredByOneUndo).toBe(true);
  });

  it('先頭の余白を詰める時はロックされた原音を動かさず、末尾のマーカーも消さない', () => {
    const doc = spacedDocument();
    expect(edits.planCloseEdgeGap(doc, 'leading', new Set(['a1']))).toMatchObject({notice: expect.stringContaining('ロック')});
    expect(edits.planCloseEdgeGap(doc, 'trailing', new Set(['a1']))).toHaveProperty('command');
    const marked = throughServer(doc, {type:'add-edit-note', text:'末尾の目印', frame:2850, at:'2026-12-06T00:00:00.000Z', marker:{}}).after;
    expect(edits.planCloseEdgeGap(marked, 'trailing', new Set())).toMatchObject({notice: expect.stringContaining('マーカー')});
    expect(edits.planCloseEdgeGap(labDocument(), 'leading', new Set())).toBeNull();
    expect(edits.planCloseEdgeGap({...doc, clips:[], transitions:[]}, 'trailing', new Set())).toBeNull();
  });

  it('全素材が再生範囲外の案件は、尺と素材位置を変更せず案内する', () => {
    const doc = labDocument();
    for (const clip of doc.clips) clip.startFrame += doc.sequenceEndFrame + 100;
    for (const edge of ['leading', 'trailing'] as const) {
      expect(edits.sequenceEdgeGaps(doc)[edge]).toBeUndefined();
      expect(edits.planCloseEdgeGap(doc, edge, new Set())).toMatchObject({ notice: expect.stringContaining('再生範囲') });
    }
  });

  it('範囲外にあるリンク組をそのまま残し、範囲内の末尾余白だけを詰める', () => {
    const doc = labDocument();
    for (const clip of doc.clips) if (clip.startFrame > 0) clip.startFrame = 2500;
    expect(edits.sequenceEdgeGaps(doc).trailing).toEqual({ startFrame: 1200, endFrame: 2400 });
    const plan = edits.planCloseEdgeGap(doc, 'trailing', new Set(['a1']));
    if (!plan || 'notice' in plan) throw new Error('詰める命令がありません');
    const { after, restoredByOneUndo } = throughServer(doc, plan.command);
    expect(after.sequenceEndFrame).toBe(1200);
    expect(after.clips).toEqual(doc.clips);
    expect(restoredByOneUndo).toBe(true);
  });

  it('終端をまたぐ素材は再生範囲の最後まで占有する', () => {
    const doc = labDocument();
    doc.sequenceEndFrame = 1500;
    expect(edits.sequenceEdgeGaps(doc).trailing).toBeUndefined();
    expect(edits.planCloseEdgeGap(doc, 'trailing', new Set())).toBeNull();
  });

  it.each([[2500, 12], [2400, 0], [1200, 0], [1199, 2]])('末尾で位置や長さを保てないマーカーがあれば拒否する（%i, %i）', (frame, durationFrames) => {
    const doc = labDocument();
    for (const clip of doc.clips) if (clip.startFrame > 0) clip.startFrame = 2500;
    const marked = applySequenceCommand(doc, {type:'add-edit-note', text:'目印', frame:100, at:'2026-12-06T00:00:00.000Z', marker:{durationFrames}});
    const note = marked.editNotes![0]!;
    note.frame = frame;
    delete note.anchor;
    note.resolution = 'frame-only';
    const command = {type:'trim-visible-tail-gap', endFrame:1200} as const;
    const before = structuredClone(marked);
    let applied: ReturnType<typeof applySequenceCommand> | undefined;
    let error: unknown;
    try { applied = applySequenceCommand(marked, command); } catch (caught) { error = caught; }
    expect.soft(error, `マーカー ${frame} → ${applied?.editNotes?.[0]?.frame}、尺 ${applied?.sequenceEndFrame}`)
      .toMatchObject({ message: expect.stringContaining('マーカー') });
    expect(edits.planCloseEdgeGap(marked, 'trailing', new Set())).toMatchObject({notice:expect.stringContaining('マーカー')});
    expect(marked).toEqual(before);
  });

  it('先頭境界のマーカーは位置が変わるため拒否し、末尾境界で終わるマーカーは保持する', () => {
    const doc = spacedDocument();
    const marked = applySequenceCommand(doc, {type:'add-edit-note', text:'目印', frame:100, at:'2026-12-06T00:00:00.000Z', marker:{durationFrames:4}});
    expect.soft(edits.planCloseEdgeGap(marked, 'leading', new Set())).toMatchObject({notice:expect.stringContaining('マーカー')});
    const atTail = applySequenceCommand(doc, {type:'add-edit-note', text:'目印', frame:2796, at:'2026-12-06T00:00:00.000Z', marker:{durationFrames:4}});
    const plan = edits.planCloseEdgeGap(atTail, 'trailing', new Set());
    if (!plan || 'notice' in plan) throw new Error('詰める命令がありません');
    const { after } = throughServer(atTail, plan.command);
    expect(after.editNotes).toEqual(atTail.editNotes);
    expect(after.editNoteMarkerDetails).toEqual(atTail.editNoteMarkerDetails);
  });

  it('先頭詰めは開始点を保護し、末尾詰めは新しい終端の手前の印だけを保持できる', () => {
    const doc = spacedDocument();
    expect(edits.planCloseEdgeGap(doc, 'leading', new Set(), { inFrame: 100, outFrame: null }))
      .toMatchObject({ notice: expect.stringContaining('開始点') });
    expect(edits.planCloseEdgeGap(doc, 'trailing', new Set(), { inFrame: 100, outFrame: 2800 }))
      .toMatchObject({ notice: expect.stringContaining('終了点') });
    expect(edits.planCloseEdgeGap(doc, 'trailing', new Set(), { inFrame: 100, outFrame: 2799 }))
      .toHaveProperty('command');
  });

  it('範囲外の素材と保存カットがある案件の末尾は編集記録の保護を案内する', () => {
    const doc = applySequenceCommand(labDocument(), {type:'ripple-delete', startFrame:60, endFrame:90});
    expect(doc.cutArchive?.entries.length).toBeGreaterThan(0);
    for (const clip of doc.clips) if (clip.startFrame >= 1170) clip.startFrame = 2500;
    const trailing = edits.sequenceEdgeGaps(doc).trailing!;
    expect(edits.planCloseEdgeGap(doc, 'trailing', new Set())).toMatchObject({ notice: expect.stringContaining('編集記録') });
    expect(() => applySequenceCommand(doc, {type:'trim-visible-tail-gap', endFrame:trailing.startFrame})).toThrow(/編集記録/);
  });
});
