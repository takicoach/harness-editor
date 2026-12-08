// POST /api/voice-note?id= — AI の端末の「声で入力」。録音をこの PC の whisper（常駐、voiceWorker.ts）で文字にして返す。
// 音声はこの端末内で処理する。
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { HttpError, sendJson } from './http';
import { resolveFfmpegBin, type ResolveFfmpegResult } from './resolveFfmpeg';
import { runTranscriptionProcess } from './sequence/transcriptionRunner';
import { assertContentLengthWithin, streamBodyToTempFile } from './streamUpload';
import { heavyJobCounts, heavyJobGate } from './systemLoad';
import { voiceNotes, type VoiceNoteSlot } from './voiceNoteSlot';
import { voiceWorker, VoiceWorkerError, type VoiceTranscript } from './voiceWorker';

export const VOICE_NOTE_MAX_BYTES = 10 * 1024 * 1024;
/** 画面は 60 秒で止める。圧縮音声に長い中身を詰められても、デコード後をこの秒数で打ち切る。 */
export const VOICE_NOTE_MAX_SECONDS = 65;
export const VOICE_NOTE_TIMEOUT_MS = 120_000;
/**
 * whisper は無音・小さな雑音にも文を作る（実測 2026-10-13: 無音→「ご視聴ありがとうございました。」、
 * -60dBFS 前後の雑音→文字起こし設定の initial_prompt の語の繰り返し）。声の大きさの音が
 * これだけ無ければ whisper に渡さない。話し声は Chrome の自動音量調整後で 20ms 枠の大半が -40dBFS を超える。
 */
const VOICED_DBFS = -40;
const MIN_VOICED_SECONDS = 0.3;
/** 無音の区間に whisper が作る決まり文句。文の末尾か全体がこれだけの時に落とす。 */
const STOCK_PHRASES = ['ご視聴ありがとうございました', 'ご清聴ありがとうございました', 'チャンネル登録よろしくお願いします', 'チャンネル登録お願いします'];

export interface VoiceNoteDeps {
  slot: VoiceNoteSlot;
  gate(): { allowed: boolean };
  ffmpeg(): ResolveFfmpegResult;
  run(bin: string, args: string[], signal: AbortSignal): Promise<void>;
  transcribe(wav: string, params: Record<string, unknown>, signal: AbortSignal, paramsPath: string): Promise<VoiceTranscript>;
  timeoutMs: number;
}

function defaultDeps(): VoiceNoteDeps {
  return {
    slot: voiceNotes,
    gate: () => heavyJobGate(false, { counts: heavyJobCounts({ voiceLoading: false }) }),
    ffmpeg: resolveFfmpegBin,
    run: runTranscriptionProcess,
    transcribe: (wav, params, signal, paramsPath) => voiceWorker.transcribe(wav, params, signal, paramsPath),
    timeoutMs: VOICE_NOTE_TIMEOUT_MS,
  };
}

const fail = (status: number, message: string, reason: string) => new HttpError(status, message, { reason });

/** 案件の文字起こし設定（動画の文字起こしと同じ検査）。無ければ空。 */
async function readParams(path: string): Promise<Record<string, unknown>> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) throw new Error('文字起こし設定の形式が不正です');
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('文字起こし設定の形式が不正です');
    return value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw fail(500, error instanceof Error ? error.message : String(error), 'transcribe-failed');
  }
}

/** 16bit mono wav の data チャンクを探し、20ms 枠で VOICED_DBFS を超える秒数を返す（ffmpeg は LIST チャンクを挟む）。 */
export function voicedSeconds(wav: Buffer, sampleRate = 16000): number {
  let offset = 12, data: Buffer | null = null;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4), size = wav.readUInt32LE(offset + 4);
    if (id === 'data') { data = wav.subarray(offset + 8, Math.min(wav.length, offset + 8 + size)); break; }
    offset += 8 + size + (size % 2);
  }
  if (!data) return 0;
  const frame = Math.round(sampleRate * 0.02), threshold = (10 ** (VOICED_DBFS / 20) * 32768) ** 2;
  let voiced = 0;
  for (let start = 0; start + frame * 2 <= data.length; start += frame * 2) {
    let sum = 0;
    for (let i = start; i < start + frame * 2; i += 2) { const v = data.readInt16LE(i); sum += v * v; }
    if (sum / frame > threshold) voiced++;
  }
  return voiced * 0.02;
}

export function dropStockPhrases(text: string): string {
  let result = text.trim();
  for (let changed = true; changed;) {
    changed = false;
    for (const phrase of STOCK_PHRASES) {
      const match = result.match(new RegExp(`${phrase}[。．.！!]*$`));
      if (match) { result = result.slice(0, match.index).trim(); changed = true; }
    }
  }
  return result;
}

/**
 * whisper は声が乏しいと initial_prompt の語の並びをそのまま出す（実機 2026-10-13: 何も話さずに
 * 「ドリル名は、スイング、テークバック、ハンド、クラブ、重心、加速ポイント、当て感、脱力。」が 2 回）。
 * 区切りで分けた語が PROMPT_ECHO_RUN 個以上続けて prompt の語（または語の頭）なら、その並びを落とす。
 */
const PROMPT_ECHO_RUN = 4;
export function dropPromptEcho(text: string, prompt: string): string {
  const terms = prompt.split(/[、。,.:：\s]+/).filter((term) => term.length >= 2);
  if (!terms.length) return text.trim();
  const isTerm = (chunk: string) => {
    const word = chunk.replace(/[はもがの]$/, '');
    return word.length >= 2 && terms.some((term) => term.startsWith(word));
  };
  // 偶数番目が語、奇数番目が区切り。
  const parts = text.split(/([、。,.:：！!？?\s]+)/);
  const drop = new Set<number>();
  for (let i = 0; i < parts.length; i += 2) {
    let end = i;
    while (end < parts.length && isTerm(parts[end]!)) end += 2;
    if ((end - i) / 2 >= PROMPT_ECHO_RUN) for (let k = i; k < end; k += 2) { drop.add(k); drop.add(k + 1); }
    if (end > i) i = end - 2;
  }
  return parts.filter((_, index) => !drop.has(index)).join('').replace(/^[、。,.:：！!？?\s]+/, '').trim();
}

export async function handleVoiceNotePost(
  req: IncomingMessage,
  res: ServerResponse,
  input: { projectId: string; tmpRoot: string; paramsPath: string },
  overrides: Partial<VoiceNoteDeps> = {},
): Promise<void> {
  const deps = { ...defaultDeps(), ...overrides };
  // 受付判定と枠の確保の間に await を挟まない（別の要求が割り込めない）。
  if (deps.slot.activeCount()) throw fail(409, '音声の文字化が進行中です。終わってからもう一度押してください', 'voice-busy');
  if (!deps.gate().allowed) throw fail(409, '他の重い処理が動いています。終わってからもう一度押してください', 'heavy-busy');
  const controller = deps.slot.acquire(input.projectId);
  if (!controller) throw fail(409, '音声の文字化が進行中です。終わってからもう一度押してください', 'voice-busy');
  const { signal } = controller;
  const onAborted = () => controller.abort(fail(499, '中断しました', 'aborted'));
  const onClose = () => { if (!res.writableEnded) onAborted(); };
  req.once('aborted', onAborted);
  res.once('close', onClose);
  const timer = setTimeout(() => controller.abort(fail(504, '時間内に文字にできませんでした', 'timeout')), deps.timeoutMs);
  const dir = join(input.tmpRoot, `voice-${randomUUID()}`);
  /** 中断由来の失敗は中断の理由で返す（子プロセスの終了エラーで上書きしない）。 */
  const stopped = (): HttpError => (signal.reason instanceof HttpError ? signal.reason : fail(499, '中断しました', 'aborted'));
  try {
    assertContentLengthWithin(req, VOICE_NOTE_MAX_BYTES);
    await mkdir(dir, { recursive: true });
    let upload: string;
    try {
      upload = await streamBodyToTempFile(req, dir, VOICE_NOTE_MAX_BYTES, signal);
    } catch (error) {
      if (signal.aborted) throw stopped();
      if (error instanceof HttpError && error.status === 400 && error.message.includes('空のファイル')) throw fail(422, '録音が空でした', 'empty-audio');
      throw error;
    }
    if (signal.aborted) throw stopped();

    const ffmpeg = deps.ffmpeg();
    if (!ffmpeg.ok) throw fail(500, ffmpeg.message, 'ffmpeg-missing');
    const wav = join(dir, 'voice.wav');
    try {
      await deps.run(ffmpeg.bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', upload, '-t', String(VOICE_NOTE_MAX_SECONDS),
        '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav], signal);
    } catch {
      if (signal.aborted) throw stopped();
      throw fail(422, '録音を読み取れませんでした', 'convert-failed');
    }
    if (voicedSeconds(await readFile(wav)) < MIN_VOICED_SECONDS) throw fail(422, '声が聞き取れませんでした', 'empty-audio');

    const params = { ...(await readParams(input.paramsPath)), word_timestamps: false };
    let result: VoiceTranscript;
    try {
      result = await deps.transcribe(wav, params, signal, input.paramsPath);
    } catch (error) {
      if (signal.aborted) throw stopped();
      const code = error instanceof VoiceWorkerError ? error.code : 'transcribe-failed';
      throw fail(500, error instanceof Error ? error.message : String(error),
        code === 'no-whisper-backend' || code === 'python-missing' || code === 'timeout' ? code : 'transcribe-failed');
    }
    if (signal.aborted) throw stopped();
    const text = dropStockPhrases(dropPromptEcho(result.text, result.prompt));
    if (!text) throw fail(422, '声が聞き取れませんでした', 'empty-transcript');
    sendJson(res, 200, { text });
  } finally {
    clearTimeout(timer);
    req.off('aborted', onAborted);
    res.off('close', onClose);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    deps.slot.release(controller);
  }
}
