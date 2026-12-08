import type { SequenceCommand } from '../../../../core/sequence/commands';
import { clipEnd, type SequenceAsset, type SequenceClip, type SequenceDocument } from '../../../../core/sequence/model';
import { SequenceSession } from '../../../../core/sequence/session';
import { rational as r, timeNumber } from '../../../../core/sequence/time';
import { sequenceContentBytes } from '../../../../core/sequence/validate';
import { editRequest } from '../../../../server/sequence/editRequest';

/** 実機観察の BASE と同じ並び。30fps、V1 / A1 に clipA（0〜1200 = 40 秒）と clipB（1200〜2400）。どちらも 40 秒ちょうどの素材で、後ろの余白は無い。 */
export function labDocument(): SequenceDocument {
  const asset = (id: string): SequenceAsset => ({ id, kind: 'media', file: `public/${id}.mp4`, name: id, fingerprint: `lab-${id}`, streams: [
    { index: 0, kind: 'video', codec: 'h264', duration: r(40), frameRate: r(30), width: 1920, height: 1080 },
    { index: 1, kind: 'audio', codec: 'aac', duration: r(40), sampleRate: 48000, channels: 2 },
  ] });
  const pair = (assetId: string, key: 'a' | 'b', startFrame: number): SequenceClip[] => [
    { id: `${key}-v`, name: assetId, trackId: 'v1', startFrame, durationFrames: 1200, clock: { offset: r(0), rate: r(1), duration: r(1200) }, linkGroupId: `link-${key}`,
      content: { kind: 'video', assetId, streamIndex: 0, sourceIn: r(0), rate: r(1) } },
    { id: `${key}-a`, name: assetId, trackId: 'a1', startFrame, durationFrames: 1200, clock: { offset: r(0), rate: r(1), duration: r(1200) }, linkGroupId: `link-${key}`,
      content: { kind: 'audio', assetId, streamIndex: 1, sourceIn: r(0), rate: r(1), role: 'speech', loop: false,
        settings: { gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } },
  ];
  return {
    schemaVersion: 2, id: 'lab', name: 'BASE', revision: 0, fps: r(30), resolution: { width: 1920, height: 1080 },
    sequenceEndFrame: 2400, background: '#000000', ducking: { enabled: false, strength: 'mid' },
    assets: [asset('clipA'), asset('clipB')],
    tracks: [{ id: 'v1', kind: 'visual', name: 'V1', enabled: true }, { id: 'a1', kind: 'audio', name: 'A1', enabled: true }],
    clips: [...pair('clipA', 'a', 0), ...pair('clipB', 'b', 1200)],
    transitions: [], transcripts: [], main: { videoTrackId: 'v1', audioTrackId: 'a1' },
  };
}

/** A2 に音楽（clipA の音声、0〜1200、リンクなし）を足した複製。主トラックではない。 */
export function withMusic(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc);
  next.tracks.push({ id: 'a2', kind: 'audio', name: 'A2', enabled: true });
  next.clips.push({ id: 'music', name: '音楽', trackId: 'a2', startFrame: 0, durationFrames: 1200, clock: { offset: r(0), rate: r(1), duration: r(1200) },
    content: { kind: 'audio', assetId: 'clipA', streamIndex: 1, sourceIn: r(0), rate: r(1), role: 'music', loop: false,
      settings: { gainDb: -12, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } });
  return next;
}

/** V2 に映像（clipB の映像を頭から、100〜700、リンクなし）を足した複製。主トラックではない。つなぎ目 100・700 は V1・A1 と重ならない。 */
export function withV2(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc);
  next.tracks.push({ id: 'v2', kind: 'visual', name: 'V2', enabled: true });
  next.clips.push({ id: 'overlay', name: 'V2 の映像', trackId: 'v2', startFrame: 100, durationFrames: 600, clock: { offset: r(0), rate: r(1), duration: r(600) },
    content: { kind: 'video', assetId: 'clipB', streamIndex: 0, sourceIn: r(0), rate: r(1) } });
  return next;
}

/** 素材置場から置いた音付きの B ロールの形（withV2 の後に使う）: V2 の映像（overlay）と A3 の音（overlay-a。clipB の音声、100〜700）を同じ組でリンクした複製。 */
export function withBrollAudio(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc);
  next.tracks.push({ id: 'a3', kind: 'audio', name: 'A3', enabled: true });
  next.clips.find(c => c.id === 'overlay')!.linkGroupId = 'link-broll';
  next.clips.push({ id: 'overlay-a', name: 'V2 の映像 原音', trackId: 'a3', startFrame: 100, durationFrames: 600, clock: { offset: r(0), rate: r(1), duration: r(600) }, linkGroupId: 'link-broll',
    content: { kind: 'audio', assetId: 'clipB', streamIndex: 1, sourceIn: r(0), rate: r(1), role: 'speech', loop: false, settings: { gainDb: 0, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } });
  return next;
}

/** 動画から作った案件の形: 主の記録（main）が無く、V1・A1・A2 の音楽・V2 の映像がある（create-project の道は main を書かない）。 */
export function withoutMain(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc); delete next.main; return next;
}

/** clipB を 1500 へずらして V1 / A1 の 1200〜1500 を隙間にし、V1 の隙間（1300〜1400）に図形（テロップの代わり。媒体ではない）を 1 本置いた複製。 */
export function withGapTelop(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc);
  for (const clip of next.clips) if (clip.id.startsWith('b-')) clip.startFrame = 1500;
  next.sequenceEndFrame = 2700;
  next.clips.push({ id: 'tel', name: 'テロップ', trackId: 'v1', startFrame: 1300, durationFrames: 100, clock: { offset: r(0), rate: r(1), duration: r(100) },
    content: { kind: 'shape', data: {} as never } });
  return next;
}

/** 主の記録が無く、V1 にテロップ（図形で代用。媒体ではない）が 2 本（100〜200・300〜400）だけの文書。媒体のクリップは 1 本も無い。 */
export function telopOnlyDocument(): SequenceDocument {
  const doc = labDocument(); delete doc.main; doc.clips = [];
  for (const [id, start] of [['t1', 100], ['t2', 300]] as const)
    doc.clips.push({ id, name: id, trackId: 'v1', startFrame: start, durationFrames: 100, clock: { offset: r(0), rate: r(1), duration: r(100) }, content: { kind: 'shape', data: {} as never } });
  return doc;
}

/** トラックの並び [頭, 終わり, 素材の頭のコマ]（映像・音声以外の素材の頭は -1）。試験の合否はこれで見る。 */
export type Row = [startFrame: number, endFrame: number, sourceFrame: number];
export function layout(doc: SequenceDocument, trackId: string): Row[] {
  const fps = timeNumber(doc.fps);
  return doc.clips.filter(c => c.trackId === trackId).sort((x, y) => x.startFrame - y.startFrame)
    .map(c => [c.startFrame, clipEnd(c), c.content.kind === 'video' || c.content.kind === 'audio' ? Math.round(timeNumber(c.content.sourceIn) * fps) : -1]);
}

/** 画面と同じ受け口（editRequest）を通して当て、Undo を 1 回だけ当てて元の内容に戻るかも見る。受け口や文書の検証で断られたら投げる。 */
export function throughServer(doc: SequenceDocument, command: SequenceCommand, beforeCommands: readonly SequenceCommand[] = [], options?: {libraryPlacement?:boolean}): { after: SequenceDocument; restoredByOneUndo: boolean } {
  const session = new SequenceSession('lab', doc), before = sequenceContentBytes(session.document);
  const send = (executionId: string, body: SequenceCommand | { type: 'undo' }) => {
    const request = editRequest({ sessionId: 'lab', expectedRevision: session.revision, executionId, command: body },options);
    // The server can add trusted commands, such as media registration, after validating the UI request.
    const validated = request.command;
    session.execute(validated.type !== 'undo' && validated.type !== 'redo' && beforeCommands.length
      ? {...request,command:{type:'batch',commands:[...beforeCommands,validated]}} : request);
  };
  send('op', command);
  const after = session.document;
  send('undo', { type: 'undo' });
  return { after, restoredByOneUndo: sequenceContentBytes(session.document) === before };
}
