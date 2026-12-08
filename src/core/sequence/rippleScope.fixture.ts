import { applySequenceCommand, type SequenceCommand } from './commands';
import { effectFrameAt, sourceTimeAt, type SequenceClip, type SequenceDocument } from './model';
import { rational as r, type Rational } from './time';
import { planTransition, transitionJoins } from './transitions';
import { visualKeyframeTime } from './visualTransform';

/** Synthetic inputs for stage 3d. No project, research capture, or media file is read. */
export function F0(): SequenceDocument {
  return {
    schemaVersion: 2, id: 'ripple-scope', name: '段別の時間編集', revision: 0,
    fps: r(30), resolution: { width: 320, height: 180 }, sequenceEndFrame: 120,
    background: '#000', ducking: { enabled: false, strength: 'mid' }, transcripts: [], transitions: [],
    main: { videoTrackId: 'v', audioTrackId: 'a' },
    assets: [{ id: 'media', kind: 'media', file: 'media/synthetic.mp4', name: '合成素材', fingerprint: 'synthetic', streams: [
      { kind: 'video', index: 0, codec: 'h264', duration: r(10), width: 320, height: 180, frameRate: r(30) },
      { kind: 'audio', index: 1, codec: 'aac', duration: r(10), sampleRate: 48000, channels: 2 },
    ] }],
    tracks: [
      { id: 'v', kind: 'visual', name: '映像', enabled: true },
      { id: 'a', kind: 'audio', name: '原音', enabled: true },
      { id: 't', kind: 'visual', name: '字幕', enabled: true },
      { id: 'bgm', kind: 'audio', name: '音楽', enabled: true },
    ],
    clips: [
      { id: 'v1', trackId: 'v', name: '映像', startFrame: 0, durationFrames: 120, linkGroupId: 'av', clock: clock(120),
        content: { kind: 'video', assetId: 'media', streamIndex: 0, sourceIn: r(0), rate: r(1) } },
      { id: 'a1', trackId: 'a', name: '原音', startFrame: 0, durationFrames: 120, linkGroupId: 'av', clock: clock(120), content: audio('speech') },
      { id: 't1', trackId: 't', name: '字幕', startFrame: 20, durationFrames: 60, clock: clock(60), content: { kind: 'telop', data: { text: '確認' } },
        anchor: { kind: 'source', role: 'speech', sourceAssetId: 'media', clipOccurrenceId: 'a1', sourceStart: r(2, 3), sourceEnd: r(8, 3) } },
      { id: 'music', trackId: 'bgm', name: '音楽', startFrame: 0, durationFrames: 120, clock: clock(120), content: audio('music') },
    ],
  };
}
const clock = (duration: number) => ({ offset: r(0), rate: r(1), duration: r(duration) });
function audio(role: 'speech' | 'music'): Extract<SequenceClip['content'], { kind: 'audio' }> {
  return { kind: 'audio', assetId: 'media', streamIndex: 1, sourceIn: r(0), rate: r(1), role, loop: false,
    settings: { gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } };
}
export function F1(): SequenceDocument {
  const d = F0();
  for (const c of d.clips.filter(c => c.trackId === 'v' || c.trackId === 'a')) c.durationFrames = 90;
  return d;
}
export function F2(): SequenceDocument {
  const d = F0(), music = d.clips.find(c => c.id === 'music')!;
  music.startFrame = 130; music.durationFrames = 20; music.clock = clock(20);
  d.tracks.push({ id: 'empty', kind: 'audio', name: '空段', enabled: true });
  return d;
}
export function F3(push = false): SequenceDocument {
  const d = F0(); d.clips = d.clips.filter(c => c.trackId !== 't');
  let split = applySequenceCommand(d, { type: 'split', clipIds: ['v1'], frame: 60, linked: true });
  if (push) {
    const right = split.clips.find(c => c.trackId === 'v' && c.startFrame === 60)!;
    if (right.content.kind !== 'video') throw new Error('F3 right video missing');
    split = applySequenceCommand(split, { type: 'update-clip', clipId: right.id, patch: { content: { ...right.content, sourceIn: r(3) } } });
  }
  return split;
}
export function F4(rate: Rational = r(2), legacy = false): SequenceDocument {
  let d = applySequenceCommand(F0(), { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] });
  if (legacy) return d;
  d = applySequenceCommand(d, { type: 'upgrade-native-speed' });
  d = applySequenceCommand(d, { type: 'upgrade-native-speed-operations' });
  return applySequenceCommand(d, { type: 'set-native-global-speed', rate });
}
export function F5(): SequenceDocument {
  const d = F0();
  d.tracks.push({ id: 'own', kind: 'visual', name: '別映像', enabled: true });
  const own = structuredClone(d.clips[0]!);
  own.id = 'own1'; own.trackId = 'own'; own.name = '別映像'; delete own.linkGroupId;
  d.clips.push(own);
  const registered = applySequenceCommand(d, { type: 'register-native-insert-own-speed', clipId: 'own1', linked: true });
  return applySequenceCommand(registered, { type: 'trim', clipId: 'own1', edge: 'end', frame: 150, linked: true });
}
export function F6(protectedTransition = false): SequenceDocument {
  let d = F3();
  if (protectedTransition) {
    const pair = d.clips.filter(c => c.trackId === 'v').map(c => ({ ...structuredClone(c), id: `fixed-${c.id}`, trackId: 'fixed', linkGroupId: undefined }));
    d = applySequenceCommand(d, { type: 'add-track', track: { id: 'fixed', kind: 'visual', name: '固定映像', enabled: true } });
    d = applySequenceCommand(d, { type: 'insert', clips: pair });
  }
  const join = transitionJoins(d).find(j => j.trackId === (protectedTransition ? 'fixed' : 'v'))!;
  const plan = planTransition(d, join.joinKey, 'crossfade', 10);
  if (!('transition' in plan)) throw new Error('F6 transition precondition failed');
  return applySequenceCommand(d, { type: 'set-transition', joinKey: join.joinKey, transition: plan.transition });
}
/** Same legal construction as insertOwnSpeed.test's initialEnd=90/94 case, including fps=1.
 * The negative floor is produced by real registration + global-speed commands. */
export function F7(initialEnd: 90 | 94 = 90): SequenceDocument {
  const d = F0(); d.fps = r(1); d.sequenceEndFrame = initialEnd; delete d.main;
  d.assets[0]!.streams.forEach(s => { s.duration = r(100); });
  d.tracks = [{ id: 'v', kind: 'visual', name: '挿入映像', enabled: true }, { id: 'a', kind: 'audio', name: '挿入原音', enabled: true }, { id: 'main-track', kind: 'visual', name: '主映像', enabled: true }];
  d.clips = [
    { id: 'main', trackId: 'main-track', name: '主映像', startFrame: 0, durationFrames: 100, clock: { offset: r(-2), rate: r(2), duration: r(40) }, content: { kind: 'video', assetId: 'media', streamIndex: 0, sourceIn: r(0), rate: r(1) } },
    { id: 'iv', trackId: 'v', name: '挿入映像', startFrame: 5, durationFrames: 5, linkGroupId: 'pair', clock: { offset: r(-2), rate: r(2), duration: r(40) }, content: { kind: 'video', assetId: 'media', streamIndex: 0, sourceIn: r(10), rate: r(5) } },
    { id: 'ia', trackId: 'a', name: '挿入原音', startFrame: 5, durationFrames: 5, linkGroupId: 'pair', clock: { offset: r(-3), rate: r(3), duration: r(50) }, content: { ...audio('speech'), sourceIn: r(10), rate: r(5), settings: { gainDb: -2, muted: false, fadeInFrames: 3, fadeOutFrames: 4 } } },
  ];
  let next = applySequenceCommand(d, { type: 'register-native-speed', groupId: 'g', mainClipIds: ['main'], mainAudioBindings: [] });
  next = applySequenceCommand(next, { type: 'upgrade-native-speed-operations' });
  next = applySequenceCommand(next, { type: 'register-native-insert-own-speed', clipId: 'iv', linked: true });
  return applySequenceCommand(next, { type: 'set-native-global-speed', rate: r(16) });
}
export const F8 = F5;

/** Only forwards future fields through the EXISTING reducer. No scope calculation or oracle. */
export function scopedCut(doc: SequenceDocument, startFrame: number, endFrame: number, preserveTrackIds: string[]): SequenceDocument {
  const command = { type: 'ripple-delete' as const, startFrame, endFrame, preserveTrackIds };
  return applySequenceCommand(doc, command as SequenceCommand);
}
/** Samples ignore generated IDs, but retain the complete content and independent clocks. */
export function sample(doc: SequenceDocument, trackId: string, frame: number) {
  return doc.clips.filter(c => c.trackId === trackId && c.startFrame <= frame && frame < c.startFrame + c.durationFrames)
    .map(c => ({ content: c.content.kind === 'video' || c.content.kind === 'audio' ? { ...c.content, sourceIn: undefined } : c.content,
      source: c.content.kind === 'video' || c.content.kind === 'audio' ? sourceTimeAt(c, frame, doc.fps) : null,
      effect: effectFrameAt(c, frame), keyframe: c.visual ? visualKeyframeTime(c, frame) : null }));
}
