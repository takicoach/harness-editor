import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SequenceStore, type SavedSequence } from './store';
import type { ProjectSteps, ProjectSummary } from '../../shared/types';
import { formatClock, formatSize } from '../../shared/format';
import { timeNumber } from '../../core/sequence/time';
import { nativeExportOutputName } from '../../shared/nativeExport';
import { readExportRecord } from './exportRecords';
import { thumbnailCoverOf } from '../thumbnail/cover';

export const sequenceFile = (directory: string) => join(directory, '.harness', 'project.v2.json');
/** Presence is distinct from validity: a broken v2 file must never fall back to old TSX. */
export function hasSequenceDocument(directory: string): boolean {
  try { lstatSync(sequenceFile(directory)); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
function isCurrentExport(directory: string, contentHash: string): boolean {
  try {
    const receipt = join(directory, '.harness', 'last-export.json'), info = lstatSync(receipt);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) return false;
    const data = JSON.parse(readFileSync(receipt, 'utf8'));
    if (data.contentHash !== contentHash || typeof data.jobId !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(data.jobId)) return false;
    const parent = join(directory, '.harness', 'exports'), folder = join(parent, data.jobId);
    for (const path of [parent, folder]) { const entry = lstatSync(path); if (!entry.isDirectory() || entry.isSymbolicLink()) return false; }
    const record=data.jobId.length===32 ? readExportRecord(directory,data.jobId) : null;
    const output=lstatSync(join(folder,nativeExportOutputName(record?.status.settings)));
    if(record&&(record.status.phase!=='complete'||record.status.contentHash!==contentHash||record.output?.bytes!==output.size))return false;
    return output.isFile() && !output.isSymbolicLink() && output.size > 0;
  } catch { return false; }
}
export function sequenceSteps(directory: string, saved: SavedSequence): ProjectSteps {
  return { ...documentSteps(saved.document), rendered: isCurrentExport(directory, saved.contentHash) };
}
function documentSteps(doc: SavedSequence['document']): Omit<ProjectSteps, 'rendered'> {
  return {
    transcribe: doc.transcripts.some(transcript => transcript.words.length > 0),
    cut: true,
    telop: doc.clips.some(clip => clip.content.kind === 'telop') ? 'nonempty' : 'empty',
    audio: doc.clips.some(clip => clip.content.kind === 'audio' && clip.content.role !== 'speech'),
  };
}
/** 一覧に要る、文書だけから決まる値（文書そのものは持たない）。 */
interface DocumentDigest {
  name: string; orientation: 'sq' | 'h' | 'v'; durationLabel: string; assetFiles: string[]; contentHash: string;
  videoAssetId?: string; imageAssetId?: string; audioOnly?: true; steps: Omit<ProjectSteps, 'rendered'>;
}
function digestOf(saved: SavedSequence): DocumentDigest {
  const doc = saved.document, video = doc.assets.find(asset => asset.kind === 'media' && asset.streams.some(stream => stream.kind === 'video'));
  const firstImage = video ? undefined : doc.clips.filter(clip => clip.content.kind === 'image').sort((a, b) => a.startFrame - b.startFrame)[0];
  const imageAssetId = firstImage?.content.kind === 'image' ? firstImage.content.assetId : undefined;
  const audioOnly = !video && !imageAssetId && doc.clips.some(clip => clip.content.kind === 'audio' && clip.content.role === 'speech');
  return { name: doc.name, orientation: doc.resolution.width === doc.resolution.height ? 'sq' : doc.resolution.width > doc.resolution.height ? 'h' : 'v',
    durationLabel: formatClock(doc.sequenceEndFrame / timeNumber(doc.fps)), assetFiles: doc.assets.map(asset => asset.file), contentHash: saved.contentHash,
    ...(video ? { videoAssetId: video.id } : {}), ...(imageAssetId ? { imageAssetId } : {}), ...(audioOnly ? { audioOnly: true as const } : {}), steps: documentSteps(doc) };
}
// 看板は数秒ごとに全案件を読む。中身が同じ保存ファイルは解析し直さない（store.digest。中身は毎回読んで照合する）。
const DIGEST_LIMIT = 1024;
const digests = new Map<string, { rawHash: string; value: DocumentDigest }>();
export function readSequenceSummary(directory: string): Omit<ProjectSummary, 'status' | 'id'> | null {
  const digest = new SequenceStore(directory).digest(digests, digestOf); if (!digest) return null;
  while (digests.size > DIGEST_LIMIT) digests.delete(digests.keys().next().value!);
  let size = 0;
  // Assets have project-relative, validated paths; do not follow a replaced symlink to another source.
  for (const file of digest.assetFiles) {
    try { const info = lstatSync(join(directory, file)); if (info.isFile() && !info.isSymbolicLink()) size += info.size; } catch { /* Missing assets are reported when opened. */ }
  }
  const thumbnailCover = thumbnailCoverOf(directory);
  return { name: digest.name, dir: directory, ...(thumbnailCover ? { thumbnailCover } : {}), orientation: digest.orientation,
    durationLabel: digest.durationLabel, sizeLabel: formatSize(size), videoFile: null,
    ...(digest.videoAssetId ? { videoAssetId: digest.videoAssetId } : {}), ...(digest.imageAssetId ? { imageAssetId: digest.imageAssetId } : {}), ...(digest.audioOnly ? { audioOnly: true } : {}),
    lastEditedAt: lstatSync(sequenceFile(directory)).mtimeMs, steps: { ...digest.steps, rendered: isCurrentExport(directory, digest.contentHash) } };
}
