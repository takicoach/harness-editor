// src/core/sequence/editNoteRelocation.test.ts
import { describe, expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { readCutBoundaryGroup } from './cutBoundary';
import { fixture } from './fixtures';
import { DEFAULT_TEXT_APPEARANCE, sourceTimeAt, type SequenceDocument } from './model';
import { SequenceSession } from './session';
import { compareTime, rational as r } from './time';

const AT = '2026-10-16T01:02:03.000Z';
const run = (doc: SequenceDocument, command: SequenceCommand) => applySequenceCommand(doc, command);
function base(): SequenceDocument { const doc = fixture(); doc.main = { videoTrackId: 'v1' }; return doc; }
function noted(doc: SequenceDocument, ...frames: number[]): SequenceDocument {
  for (const frame of frames) doc = run(doc, { type: 'add-edit-note', text: `指示 ${frame}`, frame, at: AT });
  return doc;
}
const place = (doc: SequenceDocument) => doc.editNotes!.map(note => [note.text, note.frame, note.resolution]);
const mainEnd = (doc: SequenceDocument) => Math.max(...doc.clips.filter(clip => clip.trackId === 'v1').map(clip => clip.startFrame + clip.durationFrames));
/** 同じ素材の同じ場面（0〜5 秒）を 2 回使う。 */
function twice(): SequenceDocument {
  const doc = base(), { linkGroupId: _link, ...video } = doc.clips.find(clip => clip.id === 'video')!;
  doc.clips = [{ ...structuredClone(video), id: 'first', durationFrames: 150, clock: { offset: r(0), rate: r(1), duration: r(150) } },
    { ...structuredClone(video), id: 'second', startFrame: 150, durationFrames: 150, clock: { offset: r(0), rate: r(1), duration: r(150) } }];
  return doc;
}
/** 同じ使用箇所の 2 片（続きの印が同じ）が同じ場面を映す（ループ）。 */
function looped(): SequenceDocument {
  const doc = twice();
  doc.clips = [{ ...doc.clips[0]!, id: 'x', durationFrames: 100, clock: { offset: r(0), rate: r(1), duration: r(100) }, continuationGroupId: 'x' },
    { ...doc.clips[1]!, id: 'y', startFrame: 100, durationFrames: 100, clock: { offset: r(0), rate: r(1), duration: r(100) }, continuationGroupId: 'x' }];
  return doc;
}
function withOtherAsset(): SequenceDocument {
  const doc = base();
  doc.assets.push({ ...structuredClone(doc.assets[0]!), id: 'other', fingerprint: 'test-other' });
  return doc;
}
/** メインの映像は 0〜150 だけ。150〜300 はメインの映像が無い。 */
function shortMain(): SequenceDocument {
  const doc = base();
  doc.clips = doc.clips.filter(clip => clip.id === 'video' || clip.id === 'audio')
    .map(clip => ({ ...clip, durationFrames: 150, clock: { ...clip.clock, duration: r(150) } }));
  return doc;
}
/** speedCommands.test.ts と同じ速度の文書（fps 1・映像は 2 倍速で 0〜4）に、メインの映像トラックを明示する。end を延ばすと映像の後ろが空く。 */
function speedDocument(end = 4): SequenceDocument {
  const doc: SequenceDocument = {schemaVersion:2,id:'split-test',name:'split',revision:0,fps:r(1),resolution:{width:640,height:360},sequenceEndFrame:end,background:'#000',ducking:{enabled:false,strength:'mid'},transcripts:[],
    assets:[{id:'asset',kind:'media',file:'media/test.mp4',name:'test',fingerprint:'private',streams:[{index:0,kind:'video',codec:'h264',duration:r(100),width:640,height:360,frameRate:r(1)},{index:1,kind:'audio',codec:'aac',duration:r(100),sampleRate:48000,channels:2}]}],
    tracks:[{id:'v',kind:'visual',name:'v',enabled:true},{id:'a',kind:'audio',name:'a',enabled:true},{id:'t',kind:'visual',name:'t',enabled:true}],
    clips:[{id:'video',trackId:'v',name:'video',startFrame:0,durationFrames:4,linkGroupId:'linked',clock:{offset:r(-1),rate:r(1),duration:r(20)},content:{kind:'video',assetId:'asset',streamIndex:0,sourceIn:r(0),rate:r(2)}},
      {id:'audio',trackId:'a',name:'audio',startFrame:0,durationFrames:4,linkGroupId:'linked',clock:{offset:r(-3),rate:r(3),duration:r(40)},content:{kind:'audio',assetId:'asset',streamIndex:1,sourceIn:r(0),rate:r(2),role:'speech',loop:false,settings:{gainDb:0,muted:false,fadeInFrames:0,fadeOutFrames:0}}},
      {id:'caption',trackId:'t',name:'caption',startFrame:1,durationFrames:2,clock:{offset:r(0),rate:r(1),duration:r(2)},content:{kind:'telop',data:{text:'保持'},appearance:{...DEFAULT_TEXT_APPEARANCE}},anchor:{kind:'source',role:'speech',sourceAssetId:'asset',clipOccurrenceId:'audio',sourceStart:r(2),sourceEnd:r(6)}}],transitions:[]};
  doc.main = { videoTrackId: 'v' };
  return doc;
}

describe('指示点の付け替え', () => {
  it('前方のカットの後も、後ろの指示は中身に付いて動き、本文と状態は変わらない', () => {
    const cut = run(noted(base(), 120), { type: 'ripple-delete', startFrame: 30, endFrame: 60 });
    expect(place(cut)).toEqual([['指示 120', 90, 'exact']]);
    expect(cut.editNotes![0]).toMatchObject({ status: 'open', version: 1 });
  });
  it('指示のある所をカットしたら lost にし、いちばん近い残っている位置（カットの境目）へ置く', () => {
    expect(place(run(noted(base(), 45), { type: 'ripple-delete', startFrame: 30, endFrame: 60 }))).toEqual([['指示 45', 30, 'lost']]);
  });
  it('分割の後は、分かれた片へ結び付け直す', () => {
    const split = run(noted(base(), 150), { type: 'split', clipIds: ['video'], frame: 100 });
    const piece = split.clips.find(clip => clip.trackId === 'v1' && clip.startFrame === 100)!;
    expect(place(split)).toEqual([['指示 150', 150, 'exact']]);
    expect(piece.id).not.toBe('video');
    expect(split.editNotes![0]!.anchor!.clipOccurrenceId).toBe(piece.id);
  });
  it('並べ替えの後も、それぞれの中身の新しい位置へ動く', () => {
    const moved = run(noted(base(), 30, 200), { type: 'reorder-ranges', ranges: [{ startFrame: 150, endFrame: 300 }, { startFrame: 0, endFrame: 150 }] });
    expect(place(moved)).toEqual([['指示 30', 180, 'exact'], ['指示 200', 50, 'exact']]);
  });
  it('速度を変えた後も、同じ場面を映すコマへ動く', () => {
    const registered = run(run(run(speedDocument(), { type: 'register-native-speed', groupId: 'group', mainClipIds: ['video'],
      mainAudioBindings: [{ audioClipId: 'audio', providerId: 'video' }] }), { type: 'upgrade-native-speed' }), { type: 'upgrade-native-speed-operations' });
    const doc = noted(registered, 2);
    expect(doc.editNotes![0]!.anchor!.sourceTime).toEqual(r(4));
    expect(place(run(doc, { type: 'set-native-global-speed', rate: r(1) }))).toEqual([['指示 2', 4, 'exact']]);
  });
  it('同じ場面を 2 回使っていても、置いた方の使用箇所に付いて動く', () => {
    const cut = run(noted(twice(), 180), { type: 'ripple-delete', startFrame: 0, endFrame: 30 });
    expect(place(cut)).toEqual([['指示 180', 150, 'exact']]);
    expect(cut.editNotes![0]!.anchor!.clipOccurrenceId).toBe('second');
  });
  it('同じ使用箇所の片が同じ場面を 2 度映す（ループ）時は、前の位置にいちばん近い方を選び ambiguous にする', () => {
    const doc = noted(looped(), 30);
    expect(place(doc)).toEqual([['指示 30', 30, 'ambiguous']]);
    expect(place(run(doc, { type: 'set-track-enabled', trackId: 'a1', enabled: false }))).toEqual([['指示 30', 30, 'ambiguous']]);
  });
  it('素材を差し替えたら lost にし、位置は動かさない', () => {
    const doc = noted(withOtherAsset(), 120), video = doc.clips.find(clip => clip.id === 'video')!;
    if (video.content.kind !== 'video') throw new Error('fixture');
    const swapped = run(doc, { type: 'update-clip', clipId: 'video', patch: { content: { ...video.content, assetId: 'other' } } });
    expect(place(swapped)).toEqual([['指示 120', 120, 'lost']]);
  });
  it('メインの映像の無い時刻の指示は、前の映像の端がずれた量だけ動く（frame-only のまま）', () => {
    const doc = noted(shortMain(), 200);
    expect(place(doc)).toEqual([['指示 200', 200, 'frame-only']]);
    expect(place(run(doc, { type: 'ripple-delete', startFrame: 30, endFrame: 60 }))).toEqual([['指示 200', 170, 'frame-only']]);
    expect(place(run(doc, { type: 'set-track-enabled', trackId: 'a1', enabled: false }))).toEqual([['指示 200', 200, 'frame-only']]);
  });
  it('元に戻すと、その時の位置と状態に戻る', () => {
    const doc = noted(base(), 120), session = new SequenceSession('s', doc);
    session.execute({ sessionId: 's', executionId: 'cut', expectedRevision: doc.revision, command: { type: 'ripple-delete', startFrame: 30, endFrame: 60 } });
    expect(place(session.document)).toEqual([['指示 120', 90, 'exact']]);
    session.execute({ sessionId: 's', executionId: 'undo', expectedRevision: doc.revision + 1, command: { type: 'undo' } });
    expect(place(session.document)).toEqual([['指示 120', 120, 'exact']]);
  });
  it('何も変えない命令では指示も文書も変わらない', () => {
    const doc = noted(base(), 120);
    expect(run(doc, { type: 'set-track-enabled', trackId: 'v1', enabled: true })).toBe(doc);
  });
});

describe('指示点の付け替え（レビュー指摘の回帰）', () => {
  it('メインの映像の後ろの区間の指示は、映像の端を削っても削った長さだけ前へ動く', () => {
    const doc = noted(shortMain(), 200);
    expect(place(run(doc, { type: 'ripple-delete', startFrame: 140, endFrame: 150 }))).toEqual([['指示 200', 190, 'frame-only']]);
    expect(place(run(doc, { type: 'ripple-delete', startFrame: 0, endFrame: 150 }))).toEqual([['指示 200', 50, 'frame-only']]);
  });
  it('メインの映像を丸ごとカットしたら、結び付けのある指示は lost にしてカットの境目へ置く', () => {
    expect(place(run(noted(shortMain(), 120), { type: 'ripple-delete', startFrame: 0, endFrame: 150 }))).toEqual([['指示 120', 0, 'lost']]);
  });
  it('指示より後ろのカットでは、frame-only の指示は動かない', () => {
    const doc = noted(shortMain(), 200);
    expect(place(run(doc, { type: 'ripple-delete', startFrame: 250, endFrame: 260 }))).toEqual([['指示 200', 200, 'frame-only']]);
    expect(place(run(doc, { type: 'ripple-delete', startFrame: 200, endFrame: 210 }))).toEqual([['指示 200', 200, 'frame-only']]);
  });
  it('メインの映像の後ろの区間へカットを戻すと、frame-only の指示は戻した長さだけ後ろへ動く', () => {
    const cut = run(noted(shortMain(), 200), { type: 'ripple-delete', startFrame: 0, endFrame: 10 }), entryId = cut.cutArchive!.entries[0]!.id;
    expect(place(cut)).toEqual([['指示 200', 190, 'frame-only']]);
    expect(place(run(cut, { type: 'restore-cut', entryId, atFrame: 160 }))).toEqual([['指示 200', 200, 'frame-only']]);
    expect(place(run(cut, { type: 'restore-cut', entryId, atFrame: 195 }))).toEqual([['指示 200', 190, 'frame-only']]);
    expect(place(run(cut, { type: 'restore-cut', entryId }))).toEqual([['指示 200', 200, 'frame-only']]);
  });
  it('メインの映像の終わりを詰めるトリムで伸ばして後ろを押し出すと、frame-only の指示は押し出した長さだけ後ろへ動く', () => {
    const split = run(noted(shortMain(), 200), { type: 'split', clipIds: ['video'], frame: 100 });
    const pushed = run(split, { type: 'trim', clipId: 'video', edge: 'end', frame: 170, ripple: true });
    expect(mainEnd(pushed)).toBe(170);
    expect(place(pushed)).toEqual([['指示 200', 220, 'frame-only']]);
  });
  it('同じ場面を 2 度映す所に足した指示は、足した時から ambiguous で、何も変えない命令では文書も版も変わらない', () => {
    const doc = noted(looped(), 30), same = run(doc, { type: 'set-track-enabled', trackId: 'v1', enabled: true });
    expect(place(doc)).toEqual([['指示 30', 30, 'ambiguous']]);
    expect(same).toBe(doc);
    expect(same.revision).toBe(doc.revision);
  });
  it('batch は子の命令ごとに付け替え、最後の位置が正しい', () => {
    const batch = (first: number, end: number): SequenceCommand => ({ type: 'batch', commands: [{ type: 'ripple-delete', startFrame: first, endFrame: end }, { type: 'ripple-delete', startFrame: 0, endFrame: 10 }] });
    expect(place(run(noted(base(), 120, 45), batch(30, 60)))).toEqual([['指示 120', 80, 'exact'], ['指示 45', 20, 'lost']]);
    expect(place(run(noted(shortMain(), 200), batch(140, 150)))).toEqual([['指示 200', 180, 'frame-only']]);
  });
  it('無音カットは区間ごとに付け替え、最後の位置が正しい', () => {
    const silence = (first: number, end: number): SequenceCommand => ({ type: 'apply-silence-cut', ranges: [{ startFrame: 0, endFrame: 10 }, { startFrame: first, endFrame: end }] });
    expect(place(run(noted(base(), 120, 45), silence(30, 60)))).toEqual([['指示 120', 80, 'exact'], ['指示 45', 20, 'lost']]);
    expect(place(run(noted(shortMain(), 200), silence(140, 150)))).toEqual([['指示 200', 180, 'frame-only']]);
  });
  it('カットの境目を広げる・狭める命令の付け替えは、子の命令をそのまま当てた結果と同じ（親でもう一度動かさない）', () => {
    for (const [doc, start, end, wider, kept] of [[noted(base(), 120, 45), 30, 60, 10, 20], [noted(shortMain(), 200, 100), 140, 145, 5, 2]] as const) {
      const cut = run(doc, { type: 'ripple-delete', startFrame: start, endFrame: end }), entryId = cut.cutArchive!.entries[0]!.id;
      const group = readCutBoundaryGroup(cut, { kind: 'entry', id: entryId }), at = group.frame!;
      const clip = cut.clips.find(item => item.content.kind === 'video' && group.adjacentLive.end.includes(item.id))!;
      const widened = run(cut, { type: 'resize-cut-boundary', cut: group.cut, edge: 'end', target: { kind: 'live', clipId: clip.id, frame: at + wider } } as SequenceCommand);
      expect(widened.editNotes).toEqual(run(cut, { type: 'ripple-delete', startFrame: at, endFrame: at + wider }).editNotes);
      const narrowed = run(widened, { type: 'resize-cut-boundary', cut: readCutBoundaryGroup(widened, { kind: 'entry', id: entryId }).cut, edge: 'start',
        target: { kind: 'archived', entryId, localFrame: kept } } as SequenceCommand);
      expect(narrowed.editNotes).toEqual(run(widened, { type: 'restore-cut', entryId, range: { startFrame: 0, endFrame: kept } }).editNotes);
    }
    const tail = run(noted(shortMain(), 200), { type: 'ripple-delete', startFrame: 140, endFrame: 145 }), group = readCutBoundaryGroup(tail, { kind: 'entry', id: tail.cutArchive!.entries[0]!.id });
    const right = tail.clips.find(item => item.content.kind === 'video' && group.adjacentLive.end.includes(item.id))!;
    expect(place(run(tail, { type: 'resize-cut-boundary', cut: group.cut, edge: 'end', target: { kind: 'live', clipId: right.id, frame: 145 } } as SequenceCommand)))
      .toEqual([['指示 200', 190, 'frame-only']]);
  });
  it('速度を変えたら、メインの映像の後ろの区間の指示は映像の終わりが動いた量だけ動く', () => {
    const registered = run(run(run(speedDocument(10), { type: 'register-native-speed', groupId: 'group', mainClipIds: ['video'],
      mainAudioBindings: [{ audioClipId: 'audio', providerId: 'video' }] }), { type: 'upgrade-native-speed' }), { type: 'upgrade-native-speed-operations' });
    const doc = noted(registered, 6);
    for (const [rate, end, frame] of [[r(1), 14, 10], [r(1, 2), 22, 18], [r(4), 8, 4], [r(3), 9, 5]] as const) {
      const sped = run(doc, { type: 'set-native-global-speed', rate });
      expect([sped.sequenceEndFrame, ...place(sped)]).toEqual([end, ['指示 6', frame, 'frame-only']]);
    }
  });
  it('時刻をずらさない命令（スリップ・リンクを外した移動）では、frame-only の指示は動かない', () => {
    const doc = noted(shortMain(), 200), video = doc.clips.find(clip => clip.id === 'video')!;
    if (video.content.kind !== 'video') throw new Error('fixture');
    expect(place(run(doc, { type: 'update-clip', clipId: 'video', patch: { content: { ...video.content, sourceIn: r(1) } } }))).toEqual([['指示 200', 200, 'frame-only']]);
    expect(place(run(doc, { type: 'move', clipIds: ['video'], deltaFrames: 10, linked: false }))).toEqual([['指示 200', 200, 'frame-only']]);
  });
  it('並べ替えでは、frame-only の指示は区間の対応で動く（残さなかった区間の指示は前の残した区間の直後へ詰める）', () => {
    const swapped = run(noted(shortMain(), 200), { type: 'reorder-ranges', ranges: [{ startFrame: 150, endFrame: 300 }, { startFrame: 0, endFrame: 150 }] });
    expect(place(swapped)).toEqual([['指示 200', 50, 'frame-only']]);
    const kept = run(noted(shortMain(), 160, 250), { type: 'reorder-ranges', ranges: [{ startFrame: 0, endFrame: 100 }, { startFrame: 200, endFrame: 300 }] });
    expect(place(kept)).toEqual([['指示 160', 100, 'frame-only'], ['指示 250', 150, 'frame-only']]);
  });
  it('速度を変えて素材の時刻がコマの途中になる時は、その時刻を映すコマ（切り捨て）へ置く', () => {
    const registered = run(run(run(speedDocument(), { type: 'register-native-speed', groupId: 'group', mainClipIds: ['video'],
      mainAudioBindings: [{ audioClipId: 'audio', providerId: 'video' }] }), { type: 'upgrade-native-speed' }), { type: 'upgrade-native-speed-operations' });
    const doc = noted(registered, 1, 3);
    expect(doc.editNotes!.map(note => note.anchor!.sourceTime)).toEqual([r(2), r(6)]);
    for (const [rate, frames] of [[r(3), [0, 2]], [r(3, 2), [1, 4]], [r(5, 2), [0, 2]]] as const) {
      const sped = run(doc, { type: 'set-native-global-speed', rate });
      expect(place(sped)).toEqual([['指示 1', frames[0], 'exact'], ['指示 3', frames[1], 'exact']]);
      for (const note of sped.editNotes!) {
        const clip = sped.clips.find(item => item.id === note.anchor!.clipOccurrenceId)!;
        expect(compareTime(sourceTimeAt(clip, note.frame, sped.fps), note.anchor!.sourceTime)).toBeLessThanOrEqual(0);
        expect(compareTime(note.anchor!.sourceTime, sourceTimeAt(clip, note.frame + 1, sped.fps))).toBeLessThan(0);
      }
    }
  });
});
