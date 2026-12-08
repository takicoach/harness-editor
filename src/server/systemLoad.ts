// src/server/systemLoad.ts — 重ジョブ（render/transcribe/denoise/normalize/preview-proxy）
// 開始 API 冒頭のサーバ側負荷ゲート。環境（CPU コア数・メモリ）から推奨同時実行数を
// 算出し、実行中の重ジョブ数がそれ以上なら confirmationRequired を返す（force で貫通可）。
import { cpus, totalmem } from 'node:os';
import { renderJobs } from './renderApi';
import { transcribeJobs } from './transcribeApi';
import { denoiseJobs } from './denoiseApi';
import { normalizeJobs } from './normalizeApi';
import { previewProxyJobs } from './previewProxyApi';
import { sequenceTranscriptions } from './sequence/transcriptions';
import { sequenceExports } from './sequence/exports';
import { activeSequenceStillCount } from './sequence/stillFrame';
import { activeProjectExportCount } from './optionalProjectExports';
import { slidesExports } from './slides/exports';
import { slidesVideoImports } from './slides/videoImport';
import { voiceNotes } from './voiceNoteSlot';
import { voiceWorker } from './voiceWorker';

/**
 * 環境（CPU コア数・メモリ）から推奨される重ジョブの最大同時実行数を算出する。
 * `max(1, min(floor(cores/4), floor(memGB/10)))`。
 * envOverride（SME_MAX_HEAVY_JOBS）が正の整数ならそれを優先する。
 */
export function recommendedMaxHeavyJobs(cores: number, memBytes: number, envOverride?: string): number {
  if (envOverride !== undefined) {
    const parsed = Number.parseInt(envOverride, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  const memGB = memBytes / 1024 ** 3;
  return Math.max(1, Math.min(Math.floor(cores / 4), Math.floor(memGB / 10)));
}

export interface HeavyJobGateDeps {
  /** 実行中の重ジョブ数を返すクロージャの束（合計が running になる）。 */
  counts: Array<() => number>;
  /** テスト用の CPU コア数注入（省略時は os.cpus().length）。 */
  cores?: number;
  /** テスト用のメモリ量注入（省略時は os.totalmem()）。 */
  memBytes?: number;
}

export type HeavyJobGateResult =
  | { allowed: true }
  | { allowed: false; running: number; recommendedMax: number };

/**
 * 重ジョブ開始 API 冒頭のゲート。
 * force=true は常に allowed:true（貫通）。
 * それ以外は running(counts の合計) が recommendedMax 未満なら allowed:true、
 * 以上なら allowed:false + running/recommendedMax を返す（呼び出し側が 409 に変換する）。
 */
export function heavyJobGate(force: boolean, deps: HeavyJobGateDeps): HeavyJobGateResult {
  if (force) {
    return { allowed: true };
  }
  const running = deps.counts.reduce((sum, count) => sum + count(), 0);
  const cores = deps.cores ?? cpus().length;
  const memBytes = deps.memBytes ?? totalmem();
  const recommendedMax = recommendedMaxHeavyJobs(cores, memBytes, process.env.SME_MAX_HEAVY_JOBS);
  if (running < recommendedMax) {
    return { allowed: true };
  }
  return { allowed: false, running, recommendedMax };
}

/** 重い処理の各マネージャ（render/transcribe/denoise/normalize/preview-proxy・新形式の文字起こしと書き出し・受け渡し先の編集ソフトへの書き出し・スライドの書き出しと動画取り込み）。スライドの縮小画像は自動で走る背景処理なので数えない（数えると利用者が押した書き出しが断られる。縮小画像の側が他の重い処理に道を譲る）の activeCount を束ねる。 */
export function heavyJobCounts(options: { voiceLoading?: boolean } = {}): Array<() => number> {
  const counts = [
    () => renderJobs.activeCount(),
    () => transcribeJobs.activeCount(),
    () => sequenceTranscriptions.activeCount(),
    () => sequenceExports.activeCount(),
    activeSequenceStillCount,
    activeProjectExportCount,
    () => denoiseJobs.activeCount(),
    () => normalizeJobs.activeCount(),
    () => previewProxyJobs.activeCount(),
    () => slidesExports.activeCount(),
    () => slidesVideoImports.activeCount(),
    () => voiceNotes.activeCount(),
  ];
  // 音声指示の文字化の準備（モデルの読み込み）。録音の文字化中は上の voiceNotes で数える。
  // 録音を受け付ける側は、自分が引き継ぐ準備を数えない（数えると上限 1 の Mac で自分の準備に断られる）。
  if (options.voiceLoading !== false) counts.push(() => (voiceWorker.isLoading() && !voiceNotes.activeCount() ? 1 : 0));
  return counts;
}
