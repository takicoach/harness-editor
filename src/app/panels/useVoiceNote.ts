import { useEffect, useRef, useState } from 'react';
import { postVoiceNote, VoiceNoteError, voiceNoteMessage, warmVoiceNote, type VoiceNoteErrorCode } from '../voiceNoteApi';

export type VoiceNoteState = 'idle' | 'requesting' | 'recording' | 'transcribing';
export const VOICE_NOTE_LIMIT_SECONDS = 60;
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/mp4'];

/** 1 回の録音。閉じた・案件を替えた後に届いた結果は、session が現役でないので捨てる。 */
interface Session {
  stream: MediaStream | null;
  /** 波形用。録音を止めたら閉じる。 */
  audio: AudioContext | null;
  recorder: MediaRecorder | null;
  chunks: Blob[];
  controller: AbortController;
  stopTimer?: ReturnType<typeof setTimeout>;
  tick?: ReturnType<typeof setInterval>;
}

function stopTracks(stream: MediaStream | null) { stream?.getTracks().forEach((track) => track.stop()); }
/** マイクと波形を止める。 */
function release(current: Session) {
  stopTracks(current.stream);
  void current.audio?.close().catch(() => undefined);
  current.audio = null;
}
/** マイクの音を波形に出すための分析器。作れない環境では波形なしで録音は続ける。 */
function openAnalyser(stream: MediaStream): { audio: AudioContext; analyser: AnalyserNode } | null {
  const Context = typeof AudioContext === 'undefined' ? undefined : AudioContext;
  if (!Context) return null;
  try {
    const audio = new Context(), analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    return { audio, analyser };
  } catch {
    return null;
  }
}
function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}
function micErrorCode(error: unknown): VoiceNoteErrorCode {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'mic-denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'mic-unavailable';
  return 'recorder-unsupported';
}

/**
 * AI への指示の音声入力（AI の端末の上のボタン）。クリックで録音開始・もう一度で停止（60 秒で自動停止）→ サーバーで文字にして onText。
 * アンマウントで録音を捨て、マイクを止め、送信中の要求を中断する。
 */
export function useVoiceNote(onText: (text: string) => void, onError: (message: string) => void, onStart?: () => void) {
  const [state, setState] = useState<VoiceNoteState>('idle');
  const [seconds, setSeconds] = useState(0);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const session = useRef<Session | null>(null);
  const callbacks = useRef({ onText, onError, onStart });
  callbacks.current = { onText, onError, onStart };

  function end(current: Session) {
    clearTimeout(current.stopTimer);
    clearInterval(current.tick);
    release(current);
    if (session.current === current) { session.current = null; setState('idle'); setSeconds(0); setAnalyser(null); }
  }
  function report(current: Session, code: VoiceNoteErrorCode, detail?: string) {
    if (session.current !== current) return;
    end(current);
    callbacks.current.onError(voiceNoteMessage(code, detail));
  }

  async function transcribe(current: Session, type: string) {
    if (session.current !== current) return;
    setState('transcribing');
    try {
      const text = (await postVoiceNote(new Blob(current.chunks, { type }), current.controller.signal)).trim();
      if (session.current !== current) return;
      if (!text) { report(current, 'empty-transcript'); return; }
      end(current);
      callbacks.current.onText(text);
    } catch (error) {
      if (current.controller.signal.aborted) return;
      if (error instanceof VoiceNoteError) report(current, error.code, error.message);
      else report(current, 'transcribe-failed', error instanceof Error ? error.message : undefined);
    }
  }

  async function start() {
    if (session.current) return;
    warmVoiceNote(); // 話している間に文字化の準備を済ませる
    const current: Session = { stream: null, audio: null, recorder: null, chunks: [], controller: new AbortController() };
    session.current = current;
    callbacks.current.onStart?.(); // 録音の開始時に入力先と位置を固定してもらう（編集指示の声）
    setState('requesting');
    const type = pickMimeType();
    if (!type || !navigator.mediaDevices?.getUserMedia) { report(current, 'recorder-unsupported'); return; }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      report(current, micErrorCode(error));
      return;
    }
    if (session.current !== current) { stopTracks(stream); return; } // 許可待ちの間に閉じた
    current.stream = stream;
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(stream, { mimeType: type }); } catch { report(current, 'recorder-unsupported'); return; }
    current.recorder = recorder;
    recorder.ondataavailable = (event) => { if (event.data.size > 0) current.chunks.push(event.data); };
    recorder.onstop = () => {
      release(current);
      if (session.current === current) setAnalyser(null);
      void transcribe(current, type);
    };
    recorder.start();
    const wave = openAnalyser(stream);
    if (wave) { current.audio = wave.audio; setAnalyser(wave.analyser); }
    setState('recording');
    setSeconds(0);
    const startedAt = Date.now();
    current.tick = setInterval(() => setSeconds(Math.min(VOICE_NOTE_LIMIT_SECONDS, Math.floor((Date.now() - startedAt) / 1000))), 250);
    current.stopTimer = setTimeout(stop, VOICE_NOTE_LIMIT_SECONDS * 1000);
  }

  function stop() {
    const current = session.current;
    if (!current?.recorder || current.recorder.state === 'inactive') return;
    clearTimeout(current.stopTimer);
    clearInterval(current.tick);
    current.recorder.stop(); // onstop で送る
  }

  useEffect(() => () => {
    const current = session.current;
    if (!current) return;
    session.current = null; // 以後の結果・失敗は捨てる
    current.controller.abort();
    clearTimeout(current.stopTimer);
    clearInterval(current.tick);
    if (current.recorder && current.recorder.state !== 'inactive') current.recorder.stop();
    release(current);
  }, []);

  return { state, seconds, analyser, start, stop };
}
