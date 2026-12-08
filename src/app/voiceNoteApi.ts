// 音声入力の送信と、失敗の表示文。サーバー側は src/server/voiceNoteApi.ts。
export type VoiceNoteErrorCode =
  | 'mic-denied' | 'mic-unavailable' | 'recorder-unsupported'
  | 'empty-audio' | 'empty-transcript' | 'too-large' | 'voice-busy' | 'heavy-busy'
  | 'no-whisper-backend' | 'python-missing' | 'ffmpeg-missing' | 'convert-failed' | 'transcribe-failed' | 'timeout' | 'network';

const SERVER_CODES = new Set<VoiceNoteErrorCode>([
  'empty-audio', 'empty-transcript', 'voice-busy', 'heavy-busy', 'no-whisper-backend', 'python-missing',
  'ffmpeg-missing', 'convert-failed', 'transcribe-failed', 'timeout',
]);

export class VoiceNoteError extends Error {
  constructor(readonly code: VoiceNoteErrorCode, message: string) {
    super(message);
    this.name = 'VoiceNoteError';
  }
}

/** 録音を送り、文字になった文を返す。中断は AbortError のまま投げる。 */
export async function postVoiceNote(audio: Blob, signal: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch('/api/voice-note', {
      method: 'POST', body: audio, signal, headers: { 'Content-Type': audio.type || 'application/octet-stream' },
    });
  } catch (cause) {
    if (signal.aborted) throw cause;
    throw new VoiceNoteError('network', 'エディタのサーバーに届きませんでした');
  }
  const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown; reason?: unknown } | null;
  if (res.ok && typeof body?.text === 'string') return body.text;
  const reason = body?.reason;
  const code: VoiceNoteErrorCode = res.status === 413 ? 'too-large'
    : typeof reason === 'string' && SERVER_CODES.has(reason as VoiceNoteErrorCode) ? reason as VoiceNoteErrorCode : 'transcribe-failed';
  throw new VoiceNoteError(code, typeof body?.error === 'string' ? body.error : '文字にできませんでした');
}

/** 利用者向けの表示文。原因の短い説明（detail）は文字にできなかった系にだけ添える。 */
export function voiceNoteMessage(code: VoiceNoteErrorCode, detail?: string): string {
  switch (code) {
    case 'mic-denied': return 'マイクの使用が許可されていません。Mac はシステム設定 → プライバシーとセキュリティ → マイク で許可してください。';
    case 'mic-unavailable': return 'マイクが見つかりません。マイクをつないでからもう一度押してください。';
    case 'recorder-unsupported': return 'この画面では録音できません。';
    case 'empty-audio':
    case 'empty-transcript': return '声が聞き取れませんでした。もう一度話してください。';
    case 'too-large': return '録音が長すぎます（60 秒まで）。';
    case 'voice-busy':
    case 'heavy-busy': return '他の処理が動いています。終わってからもう一度押してください。';
    case 'no-whisper-backend': return 'Whisper が見つかりません。Mac: pip install mlx-whisper / Windows: pip install openai-whisper を実行してから再度お試しください';
    case 'python-missing': return detail || 'Python が見つかりません。';
    case 'network': return 'エディタのサーバーに届きませんでした。エディタが起動しているか確認してください。';
    default: return `文字にできませんでした${detail ? `（${detail}）` : ''}。`;
  }
}

/** 録音を始めた・AI の端末を開いた合図。話している間にサーバーが文字化の準備を済ませる。失敗は文字化の時に分かるので無視する。 */
export function warmVoiceNote(): void {
  // 返事は読まないので本文を捨てる（読まない fetch は読み込み中のまま残る）。
  void fetch('/api/voice-note/warm', { method: 'POST' }).then((response) => response.body?.cancel(), () => undefined);
}
