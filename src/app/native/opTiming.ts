import { parseServerTiming, type CommandTiming } from '../../server/sequence/commandTiming';

/**
 * 操作→描画の工程別計測（ブラウザ側）。編集コマンド 1 回を実行 ID で追い、
 * send（送信）→ headers（応答ヘッダ到着）→ body（本文の受信と JSON 解析）→ accept（状態の差し替え）
 * → timeline（タイムラインの描画完了）→ scenePlan（場面計画の生成）→ frame（プレビュー iframe の描画完了）を ms で記す。
 * サーバー側の工程（read/apply/state/serialize）は Server-Timing から取り込む。
 * 直近 50 件を環状バッファで持ち、`window.__harnessOpTimings` から読める（計測スクリプト用）。製品の動作は変えない。
 */
export type OpMark = 'headers' | 'body' | 'accept' | 'timeline' | 'scenePlan' | 'frame';
export const OP_MARKS: readonly OpMark[] = ['headers', 'body', 'accept', 'timeline', 'scenePlan', 'frame'];
export interface OpTimingRecord {
  executionId: string;
  /** 送信時刻（performance.now()）。marks はここからの経過 ms。 */
  startedAt: number;
  /** 適用後の版番号。accept 以降の工程は版番号で結び付ける。 */
  revision?: number;
  marks: Partial<Record<OpMark, number>>;
  /** 完了時刻ではなく所要（ms）。scenePlanBuild＝場面計画の生成そのものにかかった時間。 */
  durations: Partial<Record<'scenePlanBuild', number>>;
  /** 回数。timelineRenders＝送信から timeline の記録までに NativeTimeline が描かれた回数（第4弾。1 操作で 3 回描いていた）。
   * documentRefetch＝手元の適用と応答の内容ハッシュが食い違い、/session/status で全文を取り直した回数（第7弾）。 */
  counts: Partial<Record<'timelineRenders' | 'documentRefetch', number>>;
  server: CommandTiming;
}
const LIMIT = 50;
const records: OpTimingRecord[] = [];
const byExecution = new Map<string, OpTimingRecord>();
const byRevision = new Map<number, OpTimingRecord>();
const rendersAtStart = new WeakMap<OpTimingRecord, number>();
let timelineRenders = 0;
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** NativeTimeline が描かれるたびに呼ぶ（計測用の数え上げ。製品の動作は変えない）。 */
export function countTimelineRender(): void { timelineRenders++; }

export function beginOp(executionId: string): void {
  const record: OpTimingRecord = { executionId, startedAt: now(), marks: {}, durations: {}, counts: {}, server: {} };
  rendersAtStart.set(record, timelineRenders);
  records.push(record); byExecution.set(executionId, record);
  while (records.length > LIMIT) { const dropped = records.shift()!; byExecution.delete(dropped.executionId); if (dropped.revision !== undefined && byRevision.get(dropped.revision) === dropped) byRevision.delete(dropped.revision); }
}
/** 最初の 1 回だけ記す（再描画で何度も呼ばれても最初の完了時刻を保つ）。 */
function mark(record: OpTimingRecord | undefined, which: OpMark): void {
  if (!record || record.marks[which] !== undefined) return;
  record.marks[which] = now() - record.startedAt;
  if (which === 'timeline') record.counts.timelineRenders = timelineRenders - (rendersAtStart.get(record) ?? timelineRenders);
}
export function markOp(executionId: string, which: OpMark): void { mark(byExecution.get(executionId), which); }
/** 全文を取り直した（手元の適用が使えなかった）ことを記す。 */
export function noteOpRefetch(executionId: string): void {
  const record = byExecution.get(executionId); if (record) record.counts.documentRefetch = (record.counts.documentRefetch ?? 0) + 1;
}
export function setOpServerTiming(executionId: string, header: string | null | undefined): void {
  const record = byExecution.get(executionId); if (record) record.server = parseServerTiming(header);
}
/** 応答が返した版番号を結び付ける。以後の timeline / scenePlan / frame は版番号で記す。 */
export function bindOpRevision(executionId: string, revision: number): void {
  const record = byExecution.get(executionId); if (!record) return;
  record.revision = revision; byRevision.set(revision, record);
}
export function markOpByRevision(revision: number, which: OpMark): void { mark(byRevision.get(revision), which); }
/** 所要を記す（最初の 1 回だけ）。 */
export function noteOpDurationByRevision(revision: number, which: keyof OpTimingRecord['durations'], ms: number): void {
  const record = byRevision.get(revision); if (record && record.durations[which] === undefined) record.durations[which] = ms;
}
/** 計測スクリプトと試験が読む。複製を返し、内部の配列は渡さない。 */
export function opTimingRecords(): OpTimingRecord[] { return records.map(record => ({ ...record, marks: { ...record.marks }, durations: { ...record.durations }, counts: { ...record.counts }, server: { ...record.server } })); }
export function resetOpTimings(): void { records.length = 0; byExecution.clear(); byRevision.clear(); }

declare global { interface Window { __harnessOpTimings?: () => OpTimingRecord[] } }
if (typeof window !== 'undefined') window.__harnessOpTimings = opTimingRecords;
