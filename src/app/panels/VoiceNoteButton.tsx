import { useVoiceNote } from './useVoiceNote';
import { VoiceWaveform } from './VoiceWaveform';
import './voiceNoteButton.css';

/**
 * 声で入力するボタン。クリックで録音開始・もう一度で停止（60 秒で自動停止）→ この PC で文字にして onText。
 * 録音中はボタンの横にマイクの音の波形を出す。
 * 送信はしない（貼り先で利用者が直してから送る）。失敗は onError ではなく自分の下に出す。
 */
export function VoiceNoteButton({ disabled = false, onText, onError, onStart, hint }: {
  disabled?: boolean;
  onText: (text: string) => void;
  onError: (message: string) => void;
  /** 録音を始めた瞬間に 1 回呼ぶ。 */
  onStart?: () => void;
  hint?: string;
}) {
  const voice = useVoiceNote(onText, onError, onStart);
  const label = voice.state === 'recording' ? `録音を止める（${voice.seconds}秒）`
    : voice.state === 'transcribing' ? '文字にしています…'
      : voice.state === 'requesting' ? 'マイクの許可を待っています…' : '声で入力';
  return <div className="voice-note">
    <button type="button" className="voice-note-button" data-state={voice.state} aria-pressed={voice.state === 'recording'}
      disabled={(disabled && voice.state === 'idle') || voice.state === 'requesting' || voice.state === 'transcribing'}
      onClick={() => { if (voice.state === 'recording') voice.stop(); else void voice.start(); }}>{label}</button>
    {voice.state === 'recording' && voice.analyser && <VoiceWaveform analyser={voice.analyser} />}
    {hint && <span className="voice-note-hint">{hint}</span>}
  </div>;
}
