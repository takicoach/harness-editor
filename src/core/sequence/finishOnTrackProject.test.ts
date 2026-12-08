/**
 * プロモード（2026-11-29 段 4・5）の壊さない確かめ（PLAN §3）。
 * 編集タブ（トラック配置）で作った案件に仕上げタブの操作（なぞってカット＝ripple-delete、赤い帯から戻す＝restore-cut（全部・範囲つき）、
 * 帯の端を引く＝resize-cut-boundary、分割）を流しても（速度を登録した案件でも）、
 * 編集の組・カメラの組・主トラック・複数トラック・マーカー・速度・版 3 が壊れないことを文書の差分で見る。
 */
import { expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { fixture } from './fixtures';
import { activeEditGroupIds, type SequenceDocument } from './model';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';
import { readCutBoundaryGroup } from './cutBoundary';
import { rational as r } from './time';

const apply = (document: SequenceDocument, command: SequenceCommand) => applySequenceCommand(document, command);

/** 編集タブで作った案件: カメラの組・段をまたぐ編集の組・明示の主トラック・マーカー・段を選んだ詰め（版 3）。speed なら編集の組の前に速度を登録する。 */
function trackMade(speed = false): SequenceDocument {
  const doc = fixture();
  const v = structuredClone(doc.clips.find(clip => clip.id === 'video')!), a = structuredClone(doc.clips.find(clip => clip.id === 'audio')!);
  v.linkGroupId = 'angle-1'; a.linkGroupId = 'angle-1';
  const source: SequenceDocument = { ...doc,
    tracks: [...doc.tracks, { id: 'v-camera', name: '映像2', kind: 'visual', enabled: true }, { id: 'a-camera', name: '原音2', kind: 'audio', enabled: true }],
    clips: [v, a, ...doc.clips.filter(clip => clip.id !== 'video' && clip.id !== 'audio'),
      { ...v, id: 'camera-2', trackId: 'v-camera', linkGroupId: 'angle-2' }, { ...a, id: 'camera-audio-2', trackId: 'a-camera', linkGroupId: 'angle-2' }] };
  let next = apply(source, { type: 'create-camera-group', groupId: 'angle-group', videoIds: [v.id, 'camera-2'], audioId: a.id } as SequenceCommand);
  if (speed) {
    const main = next.clips.filter(clip => clip.trackId === 'v1' && clip.content.kind === 'video');
    next = apply(next, { type: 'register-native-speed', groupId: 'speed', mainClipIds: main.map(clip => clip.id),
      mainAudioBindings: next.clips.filter(clip => clip.trackId === 'a1' && clip.content.kind === 'audio').map(clip => ({ audioClipId: clip.id, providerId: main.find(video => video.startFrame === clip.startFrame)!.id })) } as SequenceCommand);
    next = apply(next, { type: 'set-native-global-speed', rate: r(2) } as SequenceCommand);
  }
  // 編集タブの「グループ化」と同じ命令（NativeWorkspace の updateEditGroup）。
  next = apply(next, { type: 'batch', commands: ['telop', 'music'].map(clipId => ({ type: 'update-clip', clipId, patch: { editGroupId: 'edit-group' } })) } as SequenceCommand);
  next = apply(next, { type: 'set-main-tracks', main: { videoTrackId: 'v1', audioTrackId: 'a1' } });
  next = apply(next, { type: 'add-edit-note', text: '印', frame: Math.floor(next.sequenceEndFrame * 2 / 3), at: '2026-11-29T00:00:00.000Z', marker: { color: 'violet' } } as SequenceCommand);
  next = { ...next, markerNoteIds: next.editNotes!.map(note => note.id) };
  // 編集タブの「段を選んだ詰め」（音楽の段は守る）。これで版 3（rippleCompletion つき）になる。
  // 速度なしでは 280〜290（長さ 300）。速度 2 倍では長さが半分なので、末尾からの位置で決める。
  return apply(next, { type: 'ripple-delete', startFrame: next.sequenceEndFrame - 20, endFrame: next.sequenceEndFrame - 10, preserveTrackIds: ['a2'] });
}

/** 壊れてはいけない物の形（位置は仕上げの操作で動いてよいので、組・役割・印の対応だけを見る）。 */
function invariants(document: SequenceDocument) {
  const camera = document.clips.filter(clip => clip.cameraAngle).map(clip => [clip.trackId, clip.cameraAngle!.groupId, clip.cameraAngle!.number] as const);
  return {
    schemaVersion: document.schemaVersion,
    main: document.main,
    tracks: document.tracks.map(track => track.id),
    editGroups: [...activeEditGroupIds(document.clips)],
    editGroupTracks: [...new Set(document.clips.filter(clip => clip.editGroupId === 'edit-group').map(clip => clip.trackId))].sort(),
    cameraTracks: [...new Set(camera.map(([track]) => track))].sort(),
    cameraGroups: [...new Set(camera.map(([, group]) => group))],
    cameraNumbers: [...new Set(camera.map(([, , number]) => number))].sort(),
    markers: (document.markerNoteIds ?? []).filter(id => document.editNotes?.some(note => note.id === id)).length,
  };
}

function roundtrip(document: SequenceDocument) {
  validateSequenceDocument(document);
  expect(parseSequence(serializeSequence(document))).toEqual(document);
}

it('前提: 編集タブで作った案件は版 3 で、カメラの組・段をまたぐ編集の組・主トラック・マーカーを持つ', () => {
  const made = trackMade();
  expect(invariants(made)).toEqual({ schemaVersion: 3, main: { videoTrackId: 'v1', audioTrackId: 'a1' }, tracks: ['v1', 'v2', 'a1', 'a2', 'v-camera', 'a-camera'],
    editGroups: ['edit-group'], editGroupTracks: ['a2', 'v2'], cameraTracks: ['v-camera', 'v1'], cameraGroups: ['angle-group'], cameraNumbers: [1, 2], markers: 1 });
  roundtrip(made);
});

it('仕上げのなぞってカット（全段の詰め）を流しても、組・主トラック・マーカー・版 3 は残り、編集の組の 2 本は同じ長さだけ縮む', () => {
  const made = trackMade(), cut = apply(made, { type: 'ripple-delete', startFrame: 60, endFrame: 90 });
  expect(invariants(cut)).toEqual(invariants(made));
  const length = (document: SequenceDocument, trackId: string) => document.clips.filter(clip => clip.editGroupId === 'edit-group' && clip.trackId === trackId).reduce((sum, clip) => sum + clip.durationFrames, 0);
  for (const trackId of ['v2', 'a2']) expect(length(made, trackId) - length(cut, trackId), trackId).toBe(30);
  expect(cut.editNotes!.find(note => made.markerNoteIds!.includes(note.id))!.frame, 'マーカーはカットの分だけ前へ').toBe(170);
  roundtrip(cut);
});

it('仕上げの赤い帯から戻す（restore-cut）と、カット前と同じ組・位置に戻る', () => {
  const made = trackMade(), cut = apply(made, { type: 'ripple-delete', startFrame: 60, endFrame: 90 });
  const entry = cut.cutArchive!.entries.at(-1)!;
  const restored = apply(cut, { type: 'restore-cut', entryId: entry.id } as SequenceCommand);
  expect(invariants(restored)).toEqual(invariants(made));
  // 戻した所はつなぎ目で切れたまま残る（今の仕様）。隣り合って組・カメラ番号・有効が同じ切れ端はつないで比べる。
  const shape = (document: SequenceDocument) => {
    const pieces = document.clips.map(clip => ({ track: clip.trackId, start: clip.startFrame, end: clip.startFrame + clip.durationFrames,
      key: `${clip.editGroupId ?? ''}|${clip.cameraAngle?.number ?? ''}|${clip.enabled !== false}` }))
      .sort((x, y) => x.track.localeCompare(y.track) || x.start - y.start);
    const merged: typeof pieces = [];
    for (const piece of pieces) {
      const last = merged.at(-1);
      if (last && last.track === piece.track && last.key === piece.key && last.end === piece.start) last.end = piece.end;
      else merged.push({ ...piece });
    }
    return merged;
  };
  expect(shape(restored)).toEqual(shape(made));
  roundtrip(restored);
});

it('仕上げの分割（編集の組のクリップを切る）でも、組と版 3 は残る', () => {
  const made = trackMade(), split = apply(made, { type: 'split', clipIds: ['telop'], frame: 120 });
  const after = invariants(split);
  expect(after).toEqual(invariants(made));
  expect(split.clips.filter(clip => clip.editGroupId === 'edit-group').length, '切った両側が組に残る').toBeGreaterThanOrEqual(3);
  roundtrip(split);
});

it('仕上げの帯の端を引く（resize-cut-boundary: 縮める・広げる）でも、組・主トラック・マーカー・版 3 は残る', () => {
  const made = trackMade(), cut = apply(made, { type: 'ripple-delete', startFrame: 60, endFrame: 90 });
  const entry = cut.cutArchive!.entries.at(-1)!;
  const shrunk = apply(cut, { type: 'resize-cut-boundary', cut: { kind: 'entry', id: entry.id }, edge: 'start', target: { kind: 'archived', entryId: entry.id, localFrame: 10 } } as SequenceCommand);
  expect(shrunk.sequenceEndFrame, '帯を 10 コマ縮めた分だけ戻る').toBe(cut.sequenceEndFrame + 10);
  expect(invariants(shrunk)).toEqual(invariants(made));
  roundtrip(shrunk);
  const group = readCutBoundaryGroup(cut, { kind: 'entry', id: entry.id }), at = group.frame!;
  const live = cut.clips.find(clip => clip.content.kind === 'video' && group.adjacentLive.end.includes(clip.id))!;
  const widened = apply(cut, { type: 'resize-cut-boundary', cut: group.cut, edge: 'end', target: { kind: 'live', clipId: live.id, frame: at + 10 } } as SequenceCommand);
  expect(widened.sequenceEndFrame, '帯を 10 コマ広げた分だけ縮む').toBe(cut.sequenceEndFrame - 10);
  expect(invariants(widened)).toEqual(invariants(made));
  roundtrip(widened);
});

it('仕上げの帯の一部だけ戻す（範囲つきの restore-cut）でも、組・主トラック・マーカー・版 3 は残る', () => {
  const made = trackMade(), cut = apply(made, { type: 'ripple-delete', startFrame: 60, endFrame: 90 });
  const entry = cut.cutArchive!.entries.at(-1)!;
  const partly = apply(cut, { type: 'restore-cut', entryId: entry.id, range: { startFrame: 10, endFrame: 20 } } as SequenceCommand);
  expect(partly.sequenceEndFrame, '戻した 10 コマだけ伸びる').toBe(cut.sequenceEndFrame + 10);
  expect(invariants(partly)).toEqual(invariants(made));
  roundtrip(partly);
});

it('速度を登録した案件でも、仕上げのなぞってカットで速度・組・主トラック・版 3 は残る', () => {
  const speedy = trackMade(true);
  expect(speedy.speed, '速度が登録されている').toBeDefined();
  expect([invariants(speedy).schemaVersion, invariants(speedy).editGroups, invariants(speedy).cameraGroups]).toEqual([3, ['edit-group'], ['angle-group']]);
  const cut = apply(speedy, { type: 'ripple-delete', startFrame: 30, endFrame: 45 });
  expect(invariants(cut)).toEqual(invariants(speedy));
  expect(cut.speed, '詰めた後も速度が残る').toEqual(speedy.speed);
  roundtrip(cut);
});
