import { isMediaContent, sourceTimeAt, type ClipContent, type SequenceClip, type SequenceDocument } from '../../../core/sequence/model';
import { timeNumber } from '../../../core/sequence/time';
import { formatTimecode } from '../../../shared/timecode';

export interface InfoRow { label: string; value: string }

const AUDIO_ROLE = { speech: '話し声', music: 'BGM', effect: '効果音' } as const;
export function clipKindLabel(content: ClipContent): string {
  switch (content.kind) {
    case 'video': return '映像';
    case 'audio': return `音声（${AUDIO_ROLE[content.role] ?? '音'}）`;
    case 'image': return '画像';
    case 'telop': return 'テロップ';
    case 'title': return 'タイトル';
    case 'shape': return '図形';
    case 'scene-fade': return 'フェード';
    default: return 'クリップ';
  }
}
/** 再生位置・シーケンスの大きさ・コマ数。クリップを選んでいなくても出す。 */
export function sequenceInfoRows(doc: SequenceDocument, frame: number): InfoRow[] {
  const fps = timeNumber(doc.fps);
  return [
    { label: '再生位置', value: formatTimecode(frame, fps) },
    { label: 'シーケンスの大きさ', value: `${doc.resolution.width} × ${doc.resolution.height}` },
    { label: 'フレームレート', value: `${Number(fps.toFixed(3))} fps` },
    { label: 'コマ数', value: `${doc.sequenceEndFrame} コマ` },
    { label: '長さ', value: formatTimecode(doc.sequenceEndFrame, fps) },
  ];
}
/** 選んだクリップの情報。1 つなら詳細、複数なら件数と範囲、無ければ空。 */
export function clipInfoRows(doc: SequenceDocument, selected: readonly string[]): InfoRow[] {
  const fps = timeNumber(doc.fps);
  const clips = selected.map(id => doc.clips.find(clip => clip.id === id)).filter((clip): clip is SequenceClip => !!clip);
  if (!clips.length) return [];
  const start = Math.min(...clips.map(clip => clip.startFrame)), end = Math.max(...clips.map(clip => clip.startFrame + clip.durationFrames));
  const span: InfoRow[] = [
    { label: '開始', value: formatTimecode(start, fps) },
    { label: '終了', value: formatTimecode(end, fps) },
    { label: '長さ', value: formatTimecode(end - start, fps) },
  ];
  if (clips.length > 1) return [{ label: '選択', value: `${clips.length} 個のクリップ` }, ...span];
  const clip = clips[0]!;
  const rows: InfoRow[] = [
    { label: '名前', value: clip.name },
    { label: '種類', value: clipKindLabel(clip.content) },
    { label: 'トラック', value: doc.tracks.find(track => track.id === clip.trackId)?.name ?? '' },
    ...span,
  ];
  const content = clip.content;
  if (isMediaContent(content)) {
    const asset = doc.assets.find(item => item.id === content.assetId);
    if (asset) rows.push({ label: '素材', value: asset.name });
    try {
      const from = timeNumber(sourceTimeAt(clip, clip.startFrame, doc.fps)) * fps;
      const to = timeNumber(sourceTimeAt(clip, clip.startFrame + clip.durationFrames, doc.fps)) * fps;
      rows.push({ label: '素材の中の位置', value: `${formatTimecode(from, fps)} 〜 ${formatTimecode(to, fps)}` });
    } catch { /* 位置が決められないクリップは出さない */ }
  }
  return rows;
}
