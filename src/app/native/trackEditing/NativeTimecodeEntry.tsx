import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { formatTimecode } from '../../../shared/timecode';

import { parseEntry, type NativeTimecodeEntryHandle, type NativeTimecodeEntryProps } from '../timecodeEntry';
export { parseEntry, type NativeTimecodeEntryHandle } from '../timecodeEntry';

const ENTRY_HINT = '時:分:秒:コマ（00:01:00:00）か数字だけ（10000 = 1 分）で入力してください';

/** Track 配置の編集タブの時間表示。押すと入力欄になり、Enter で移る。Esc か外を押すと取り消す。確定・取り消しの後はボタンへフォーカスを戻す。 */
export const NativeTimecodeEntry = forwardRef<NativeTimecodeEntryHandle, NativeTimecodeEntryProps>(function NativeTimecodeEntry({frame, fps, endFrame, dropFrame, ariaShortcut, onSeek, children}, ref) {
  const [draft, setDraft] = useState<string | null>(null), [error, setError] = useState('');
  const button = useRef<HTMLButtonElement>(null), refocus = useRef(false);
  useEffect(() => {
    if (draft === null && refocus.current) { refocus.current = false; button.current?.focus(); }
  }, [draft]);
  const open = () => {
    if (draft !== null) return;
    setDraft(formatTimecode(frame, fps, dropFrame));
    setError('');
  };
  useImperativeHandle(ref, () => ({open}));
  if (draft === null) return <button ref={button} type="button" className="native-timecode-entry" aria-label="再生位置を入力"
    aria-keyshortcuts={ariaShortcut} title="押して時間を入力（例 00:01:00:00・10000）" onClick={open}>{children}</button>;
  const close = (restoreFocus: boolean) => { refocus.current = restoreFocus; setDraft(null); setError(''); };
  const commit = () => {
    const at = parseEntry(draft, fps, dropFrame);
    if (at === null) { setError(ENTRY_HINT); return; }
    if (at >= Math.max(1, endFrame)) { setError(`最後のコマは ${formatTimecode(Math.max(0, endFrame - 1), fps, dropFrame)} です`); return; }
    close(true); onSeek(at);
  };
  return <span className="native-timecode-entry-edit">
    <input autoFocus aria-label="再生位置（時:分:秒:コマ）" aria-invalid={error !== ''} value={draft} spellCheck={false}
      onFocus={event => event.currentTarget.select()}
      onChange={event => { setDraft(event.currentTarget.value); setError(''); }}
      onBlur={() => close(false)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return; // IME 変換中（Safari は確定直後の Enter が keyCode 229）の Enter・Esc は変換の操作
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); close(true); } // 止まるのはバブル段まで。キャプチャ段の window リスナーはこれより先に走る
      }} />
    {error && <span className="native-timecode-entry-error" role="alert">{error}</span>}
  </span>;
});
