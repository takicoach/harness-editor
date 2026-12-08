import { useEffect, useRef } from 'react';
import { useFocusTrap } from '../useFocusTrap';
import { isEscape } from './keyboard';

export const FORMAT_CONFIRM_TITLE = 'この案件の保存形式が新しくなります';
export const FORMAT_CONFIRM_BODY = 'ロックした段を残して詰めると、この案件は新しい形式で保存されます。古い版の Harness Editor では開けなくなります。変わる前の状態は、案件フォルダに写しとして残します。';
const RESTORE_HEAD = '古い版で開きたい時は、案件フォルダを Finder で開き、⌘⇧. を押して隠れている .harness を見えるようにします。中の project.v2.json を別の名前（例 project.v2.new.json）に変えます。';
const RESTORE_NEWEST = '名前が project.v2.before-format3 で始まる写しのうち、一番新しい物（Finder の「変更日」で確かめます）';
const RESTORE_TAIL = '新しい形式での編集は、名前を変えた方のファイルに残ります。';
/**
 * 戻し方の文。写しの名前が分かっていれば（copyName）その名前をそのまま見せる。保存の途中で止まると、その名前に予約の跡だけが残り、
 * 写しは次の保存で日時つきの名前に置かれるので、その時の選び方も添える。名前がまだ決まらない時は選び方だけを書く。
 */
export function formatConfirmRestore(copyName?: string | null): string {
  return copyName
    ? `${RESTORE_HEAD}次に、写し「${copyName}」の名前を project.v2.json に変えてください。この写しの中身が harnessFormat3CopyReservation の 1 行だけ、または空の時は、写しを置く前に止まった跡なので使わず、${RESTORE_NEWEST}を使います。${RESTORE_TAIL}`
    : `${RESTORE_HEAD}次に、${RESTORE_NEWEST}の名前を project.v2.json に変えてください。中身が harnessFormat3CopyReservation の 1 行だけの物と空の物は、写しを置く前に止まった跡なので使いません。${RESTORE_TAIL}`;
}

/**
 * 保存形式が新しくなる最初の 1 回だけ出す確認。Enter＝続ける、Esc＝やめる。背景のクリックはやめる。
 * 閉じる動きは呼び手（useNativeSession）が答えを受けて決める。
 */
export function NativeFormatConfirmDialog({ onAnswer, copyName }: { onAnswer(proceed: boolean): void; copyName?: string | null }) {
  const root = useRef<HTMLDivElement>(null), proceedButton = useRef<HTMLButtonElement>(null);
  const answer = useRef(onAnswer); answer.current = onAnswer;
  useFocusTrap(root);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    proceedButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (isEscape(event)) { event.preventDefault(); event.stopPropagation(); answer.current(false); return; }
      if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement && event.target.dataset.answer === 'decline')) {
        event.preventDefault(); event.stopPropagation(); answer.current(true);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); previous?.focus(); };
  }, []);
  return <div className="native-dialog-backdrop" onClick={() => onAnswer(false)}>
    <div ref={root} className="native-dialog native-format-confirm" role="alertdialog" aria-modal="true" aria-label={FORMAT_CONFIRM_TITLE} aria-describedby="native-format-confirm-body" onClick={event => event.stopPropagation()}>
      <div className="native-dialog-head"><strong>{FORMAT_CONFIRM_TITLE}</strong></div>
      <p id="native-format-confirm-body">{FORMAT_CONFIRM_BODY}</p>
      <p className="native-subtle">{formatConfirmRestore(copyName)}</p>
      <div className="export-actions">
        <button type="button" className="export-cancel" data-answer="decline" onClick={() => onAnswer(false)}>やめる</button>
        <button ref={proceedButton} type="button" className="export-start" data-answer="proceed" onClick={() => onAnswer(true)}>続ける</button>
      </div>
    </div>
  </div>;
}
