/**
 * ホームの「時間軸」表示（1 行＝案件 1 本）の型と純関数。
 * 帯にするのは時刻の記録がある段階だけ。カット・テロップ・確認・公開は時刻の記録が無いので作らない。
 */

/** 帯の種類。activity は `.sme/status.json` の作業中表示（一覧の要約から画面側で足す）。 */
export type TimelineKind = 'import' | 'transcribe' | 'export' | 'ai' | 'activity';
/** unknown: AI の操作の結果が確かめられていない（完了とも失敗とも数えない）。 */
export type TimelineState = 'running' | 'done' | 'failed' | 'cancelled' | 'unknown';

export interface TimelineSegment {
  kind: TimelineKind;
  /** 始まり（ミリ秒）。 */
  start: number;
  /** 終わり（ミリ秒）。実行中は null。 */
  end: number | null;
  state: TimelineState;
  /** 終わりが記録の欄ではなくファイルの最終更新時刻か（説明に出す）。 */
  endFromFileTime?: boolean;
  /** 記録の最終更新（ミリ秒）。実行中の帯が止まっているかの判定に使う。 */
  lastWriteAt: number;
  /** 進み具合 0〜1（記録にある時だけ）。 */
  progress?: number;
  /** 書き出しの出力の大きさ（例 "1920x1080"）。見込みの比較に使う。 */
  outputKey?: string;
  /** 書き出しの全コマ数。 */
  frames?: number;
  /** AI の作業の種類（配置作業・編集操作）や作業中表示の工程名。案件名・素材名は入れない。 */
  label?: string;
  /** 利用者の判断を待っている（取り込みの素材選び・確定できなかった等）。確認待ちに出し、止まっている扱いにしない。 */
  waitingFor?: string;
}

export interface ProjectTimelineEntry {
  id: string;
  segments: TimelineSegment[];
}

export interface ProjectTimelineResponse {
  schemaVersion: 1;
  /** サーバーが記録を読んだ時刻。 */
  observedAt: number;
  /** これより前に終わった記録は含まない。 */
  since: number;
  projects: ProjectTimelineEntry[];
}

export const TIMELINE_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
export const TIMELINE_POLL_MS = 15_000;
/** 取得がこれより古ければ「更新が遅れています」として薄く出す。 */
export const TIMELINE_STALE_DATA_MS = TIMELINE_POLL_MS * 3;
/** 実行中のはずの記録がこれだけ更新されなければ止まっている扱い。 */
export const JOB_SILENT_MS = 10 * 60_000;
export const AI_SILENT_MS = 30 * 60_000;

const HOUR = 60 * 60_000;
/** +/- で切り替える表示の幅（ミリ秒）。既定は 12 時間。 */
export const TIMELINE_ZOOMS: readonly number[] = [HOUR, 3 * HOUR, 12 * HOUR, 24 * HOUR, 3 * 24 * HOUR, 7 * 24 * HOUR];
export const DEFAULT_ZOOM_INDEX = 2;

export const KIND_LABEL: Record<TimelineKind, string> = {
  import: '取り込み', transcribe: '文字起こし', export: '書き出し', ai: 'AI の作業', activity: 'AI 作業中の表示',
};
export const STATE_LABEL: Record<TimelineState, string> = {
  running: '実行中', done: '完了', failed: '失敗', cancelled: '取り消し', unknown: '結果不明',
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** 同じ種類の完了した帯の所要時間の中央値（「普段どれくらい」）。2 回未満なら null。 */
export function typicalDuration(kind: TimelineKind, entries: readonly ProjectTimelineEntry[]): { ms: number; samples: number } | null {
  const durations = entries.flatMap((entry) => entry.segments)
    .filter((segment) => segment.kind === kind && segment.state === 'done' && segment.end !== null && segment.end > segment.start)
    .map((segment) => segment.end! - segment.start);
  return durations.length >= 2 ? { ms: median(durations), samples: durations.length } : null;
}

export interface ExportEstimate {
  /** 終わるまでの見込み（ミリ秒）。経過が見込みを超えたら 0。 */
  remainingMs: number;
  /** 見込みの終わりの時刻。 */
  finishAt: number;
  /** 根拠にした過去の書き出しの回数。 */
  samples: number;
  /** 経過が見込みを超えているか。 */
  overdue: boolean;
}

/**
 * 実行中の書き出しの残りの見込み。全案件の過去の完了した書き出しのうち、出力の大きさが同じ物（2 回以上）の
 * 「1 コマあたりの所要時間」の中央値 × 全コマ数 − 経過。順番待ちの時間を含む。根拠が足りなければ null。
 */
export function exportEstimate(running: TimelineSegment, entries: readonly ProjectTimelineEntry[], now: number): ExportEstimate | null {
  if (running.kind !== 'export' || running.state !== 'running' || !running.outputKey || !running.frames || running.frames <= 0) return null;
  const rates = entries.flatMap((entry) => entry.segments)
    .filter((segment) => segment.kind === 'export' && segment.state === 'done' && segment.outputKey === running.outputKey
      && segment.end !== null && segment.end > segment.start && (segment.frames ?? 0) > 0)
    .map((segment) => (segment.end! - segment.start) / segment.frames!);
  if (rates.length < 2) return null;
  const expected = median(rates) * running.frames, elapsed = Math.max(0, now - running.start);
  return { remainingMs: Math.max(0, expected - elapsed), finishAt: running.start + expected, samples: rates.length, overdue: elapsed > expected };
}

/** 帯が止まっているか（実行中なのに記録が長く更新されない）。 */
export function segmentSilent(segment: TimelineSegment, now: number): boolean {
  if (segment.state !== 'running' || segment.kind === 'activity' || segment.waitingFor) return false;
  return now - segment.lastWriteAt > (segment.kind === 'ai' ? AI_SILENT_MS : JOB_SILENT_MS);
}

export type TimelineSection = 'attention' | 'stalled' | 'running' | 'recent' | 'done' | 'idle';
export const SECTION_ORDER: readonly TimelineSection[] = ['attention', 'stalled', 'running', 'recent', 'done', 'idle'];
export const SECTION_LABEL: Record<TimelineSection, string> = {
  attention: 'あなたの確認待ち', stalled: '止まっている', running: '進行中', recent: '最近動いた', done: '書き出し済み', idle: '動きなし',
};
/** 初めから畳んでおく区分け。 */
export const COLLAPSED_SECTIONS: ReadonlySet<TimelineSection> = new Set(['done', 'idle']);

/** 区分けに使う、一覧の要約と AI の状態から必要な事実だけ。 */
export interface RowFacts {
  status: string;
  lastEditedAt?: number;
  activityLabel?: string;
  activityStale?: boolean;
  humanReview?: 'pending' | 'partial' | 'reviewed' | 'unavailable' | null;
  operationUnknown?: boolean;
  editorFailed?: boolean;
}

const latestOf = (segments: readonly TimelineSegment[], kind: TimelineKind) =>
  segments.filter((segment) => segment.kind === kind && segment.state !== 'cancelled').sort((a, b) => b.start - a.start)[0];

/** 確認待ち・止まっている理由（記録がある物だけ）。 */
export function rowReasons(facts: RowFacts, segments: readonly TimelineSegment[], now: number): { attention: string[]; stalled: string[] } {
  const attention: string[] = [], stalled: string[] = [];
  if (facts.humanReview === 'pending' || facts.humanReview === 'partial') attention.push('AI の変更をまだ確認していません');
  if (facts.operationUnknown) attention.push('AI の操作の結果を確かめてください');
  if (facts.editorFailed) attention.push('編集画面で読み込みに失敗しています');
  if (latestOf(segments, 'export')?.state === 'failed') attention.push('書き出しが失敗したままです');
  if (latestOf(segments, 'transcribe')?.state === 'failed') attention.push('文字起こしが失敗したままです');
  if (segments.some((segment) => segment.kind === 'ai' && segment.state === 'unknown')) attention.push('AI の操作の結果を確かめてください');
  for (const segment of segments) if (segment.state === 'running' && segment.waitingFor) attention.push(segment.waitingFor);
  if (facts.activityLabel && facts.activityStale) stalled.push('AI 作業中の表示が 2 時間を超えています');
  for (const segment of segments) if (segmentSilent(segment, now)) stalled.push(`${KIND_LABEL[segment.kind]}の記録が更新されていません`);
  return { attention: [...new Set(attention)], stalled: [...new Set(stalled)] };
}

/** 行を 1 つの区分けへ入れる。上から順に優先。 */
export function classifyRow(facts: RowFacts, segments: readonly TimelineSegment[], now: number): TimelineSection {
  const reasons = rowReasons(facts, segments, now);
  if (reasons.attention.length) return 'attention';
  if (reasons.stalled.length) return 'stalled';
  if (segments.some((segment) => segment.state === 'running') || (facts.activityLabel && !facts.activityStale)) return 'running';
  if (facts.status === 'rendered') return 'done';
  const last = Math.max(facts.lastEditedAt ?? 0, ...segments.map((segment) => segment.end ?? segment.start));
  return now - last <= TIMELINE_LOOKBACK_MS ? 'recent' : 'idle';
}

/** 行の最後の動き（区分け内の並び順）。 */
export function lastMovement(facts: Pick<RowFacts, 'lastEditedAt'>, segments: readonly TimelineSegment[], now: number): number {
  return Math.max(facts.lastEditedAt ?? 0, ...segments.map((segment) => (segment.state === 'running' ? now : segment.end ?? segment.start)));
}

/** 時刻を表示の幅の中の位置（0〜1、外は切り詰めない）へ。右端が今＋幅の 1/8（見込みを置く余白）。 */
export function timeScale(now: number, zoomMs: number): { from: number; to: number; x: (time: number) => number } {
  const to = now + zoomMs / 8, from = to - zoomMs;
  return { from, to, x: (time) => (time - from) / zoomMs };
}

/** 目盛り（表示の幅に合わせた区切り）。 */
export function timeTicks(from: number, to: number): number[] {
  const span = to - from;
  const step = [15 * 60_000, 30 * 60_000, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR].find((value) => span / value <= 8) ?? 24 * HOUR;
  const offset = new Date(from).getTimezoneOffset() * 60_000;
  const ticks: number[] = [];
  for (let time = Math.ceil((from - offset) / step) * step + offset; time <= to; time += step) ticks.push(time);
  return ticks;
}

/** 「1 時間 5 分」「40 秒」の形。 */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} 時間 ${rest} 分` : `${hours} 時間`;
  return `${Math.round(hours / 24)} 日`;
}

/** 「11/28 14:05」の形（今日なら時刻だけ）。 */
export function formatClock(time: number, now: number): string {
  const date = new Date(time), today = new Date(now);
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === today.toDateString() ? hm : `${date.getMonth() + 1}/${date.getDate()} ${hm}`;
}
