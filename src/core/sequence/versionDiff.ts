/**
 * 版の履歴（束 D2）の「比べる」と、版の行の「クリップ 1 · 字幕 4」。
 * 2 つのシーケンス文書の違いを、利用者の言葉の種類（クリップ・字幕・音・その他）ごとの件数にする。
 * JSON の差分ではなく、クリップは ID で突き合わせて「追加・削除・変更」を数える。版の番号（revision）は数えない。
 * 型だけを読む純粋な関数（画面からも使える）。
 */
import type { SequenceClip, SequenceDocument } from './model';

export type VersionChangeKind = 'clips' | 'captions' | 'audio';
export interface ClipChangeCount { added: number; removed: number; changed: number; names: string[] }
export interface VersionChangeSummary {
  clips: ClipChangeCount;
  captions: ClipChangeCount;
  audio: ClipChangeCount;
  /** クリップ以外。changed は変わった物の数、areas は変わった所の名前（出現順・重複なし）。 */
  other: { changed: number; areas: string[] };
}
export interface VersionChangeCounts { clips: number; captions: number; audio: number; other: number }

const KIND_LABEL: Record<VersionChangeKind | 'other', string> = { clips: 'クリップ', captions: '字幕', audio: '音', other: 'その他' };
/** 言葉の一覧に添える名前の数（種類ごと）。 */
const NAME_LIMIT = 3;

export function clipChangeKind(clip: SequenceClip): VersionChangeKind {
  const kind = clip.content.kind;
  return kind === 'telop' || kind === 'title' ? 'captions' : kind === 'audio' ? 'audio' : 'clips';
}

function clipName(clip: SequenceClip): string {
  if (clip.name) return clip.name;
  const content = clip.content;
  if ((content.kind === 'telop' || content.kind === 'title') && typeof content.data.text === 'string') return content.data.text;
  return clip.id;
}

/** 鍵の順に依らない文字列（読み込み経路で鍵の順が違っても同じ中身を同じと見る）。 */
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stable(object[key])}`).join(',')}}`;
}

function byId<T extends { id: string }>(items: readonly T[] | undefined): Map<string, string> {
  return new Map((items ?? []).map(item => [item.id, stable(item)]));
}
function changedItems<T extends { id: string }>(before: readonly T[] | undefined, after: readonly T[] | undefined): number {
  const a = byId(before), b = byId(after);
  let count = 0;
  for (const [id, text] of a) if (b.get(id) !== text) count++;
  for (const id of b.keys()) if (!a.has(id)) count++;
  return count;
}

/** シーケンスそのものの設定（クリップ・トラック・素材などの一覧を除いた所）。 */
const LIST_FIELDS = new Set(['revision', 'clips', 'tracks', 'assets', 'transitions', 'transcripts', 'scriptDocument', 'editNotes',
  'editNoteMarkerDetails', 'markerNoteIds', 'materialFolders', 'cutArchive']);
function settingsOf(document: SequenceDocument): string {
  return stable(Object.fromEntries(Object.entries(document).filter(([key]) => !LIST_FIELDS.has(key))));
}

export function summarizeSequenceChanges(before: SequenceDocument, after: SequenceDocument): VersionChangeSummary {
  const empty = (): ClipChangeCount => ({ added: 0, removed: 0, changed: 0, names: [] });
  const summary: VersionChangeSummary = { clips: empty(), captions: empty(), audio: empty(), other: { changed: 0, areas: [] } };
  const previous = new Map(before.clips.map(clip => [clip.id, clip]));
  const next = new Map(after.clips.map(clip => [clip.id, clip]));
  const note = (clip: SequenceClip, field: 'added' | 'removed' | 'changed') => {
    const bucket = summary[clipChangeKind(clip)];
    bucket[field]++;
    bucket.names.push(clipName(clip));
  };
  for (const [id, clip] of previous) {
    const now = next.get(id);
    if (!now) note(clip, 'removed');
    else if (stable(clip) !== stable(now)) note(now, 'changed');
  }
  for (const [id, clip] of next) if (!previous.has(id)) note(clip, 'added');

  const area = (name: string, count: number) => {
    if (count <= 0) return;
    summary.other.changed += count;
    if (!summary.other.areas.includes(name)) summary.other.areas.push(name);
  };
  area('トラック', changedItems(before.tracks, after.tracks));
  area('つなぎ効果', changedItems(before.transitions, after.transitions));
  area('素材', changedItems(before.assets, after.assets));
  area('マーカー', changedItems(before.editNotes, after.editNotes));
  area('文字起こし', stable(before.transcripts) === stable(after.transcripts) ? 0 : 1);
  area('台本', stable(before.scriptDocument) === stable(after.scriptDocument) ? 0 : 1);
  area('シーケンスの設定', settingsOf(before) === settingsOf(after) ? 0 : 1);
  return summary;
}

export function changeCounts(summary: VersionChangeSummary): VersionChangeCounts {
  const total = (count: ClipChangeCount) => count.added + count.removed + count.changed;
  return { clips: total(summary.clips), captions: total(summary.captions), audio: total(summary.audio), other: summary.other.changed };
}

/** 版の行に出す「クリップ 1 · 字幕 4」。0 の種類は出さない。全部 0 なら「変更なし」。 */
export function describeChangeCounts(counts: VersionChangeCounts): string {
  const parts = (['clips', 'captions', 'audio', 'other'] as const).filter(kind => counts[kind] > 0).map(kind => `${KIND_LABEL[kind]} ${counts[kind]}`);
  return parts.length ? parts.join(' · ') : '変更なし';
}

/** 「比べる」の言葉の一覧。種類ごとに 1 行（変わった種類だけ）。 */
export function describeChangeSummary(summary: VersionChangeSummary): string[] {
  const lines: string[] = [];
  for (const kind of ['clips', 'captions', 'audio'] as const) {
    const count = summary[kind];
    const parts = [count.added && `${count.added} 件追加`, count.removed && `${count.removed} 件削除`, count.changed && `${count.changed} 件変更`].filter(Boolean);
    if (!parts.length) continue;
    const names = count.names.slice(0, NAME_LIMIT).map(name => `「${name}」`).join('');
    const rest = count.names.length > NAME_LIMIT ? `ほか ${count.names.length - NAME_LIMIT} 件` : '';
    lines.push(`${KIND_LABEL[kind]}: ${parts.join('・')}（${names}${rest}）`);
  }
  if (summary.other.areas.length) lines.push(`${KIND_LABEL.other}: ${summary.other.areas.join('・')}`);
  return lines;
}
