import type { DraftCommitResult, NativeEditNotesPanelProps } from './editNotesUi';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { EDIT_NOTE_REQUEST_MESSAGES } from '../../shared/editNotes';
import { DOCK_HOVER_ZONE, DOCK_SCROLL_START, DOCK_TOP_ZONE, EDIT_NOTE_STATUS_LABEL, activeRequestId, editNoteFlags, formatNoteTime, nextDockScroll, numberedEditNotesWithDraft, openEditNoteIds, planDraftCommit, requestedNotes,
  type DockScroll } from './editNotesView';
import { VoiceNoteButton } from '../panels/VoiceNoteButton';
import { isEscape } from './keyboard';
import { PaidOfferBand } from '../offer/PaidOfferBand';
import { NOTES_PAID_OFFER_TEXT } from '../../shared/paidOffer';
import './native-edit-notes.css';

export type { NativeEditNotesPanelProps } from './editNotesUi';
export function notePanelHost(hidden: boolean, content: ReactNode) {
  return <div className="native-right-content native-edit-notes-host" id="native-panel-notes" hidden={hidden}>{content}</div>;
}
export function notePanelStatus(progress: { total: number; done: number }) {
  return <p className="native-edit-notes-ai-status" role="status">編集指示 {progress.total} 件を直しています（{progress.done} / {progress.total} 済）</p>;
}
/** 日本語の変換中の Enter（確定のための Enter）では追加しない。 */
const composing = (event: KeyboardEvent<HTMLElement>) => event.nativeEvent.isComposing || event.keyCode === 229;

/** 右の欄の「指示」タブ（仕上げ・設計「画面」）。入力欄・一覧・AI へのまとめての依頼。 */
export function NativeEditNotesPanel(props: NativeEditNotesPanelProps) {
  const { document: doc, insert, draft, request, busy } = props;
  const [text, setText] = useState(''), [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const textRef = useRef(text); textRef.current = text;
  const composingRef = useRef(false);
  // 上の欄（依頼と「指示を足す」）は一覧を下へ送ると隠れ、上へ戻す・欄の上端にマウスを寄せる・入力欄を開くと出る（Mac の Dock の自動で隠す）。
  const scroller = useRef<HTMLDivElement>(null), hoverShown = useRef(false);
  const [dock, setDock] = useState<DockScroll>(DOCK_SCROLL_START);
  const showDock = () => setDock(prev => prev.hidden ? { ...prev, hidden: false, travel: 0 } : prev);
  const onListScroll = () => { hoverShown.current = false; const top = scroller.current?.scrollTop ?? 0; setDock(prev => nextDockScroll(prev, top)); };
  const onPointerNearTop = (event: MouseEvent<HTMLDivElement>) => {
    const box = scroller.current?.getBoundingClientRect();
    if (dock.hidden && box && event.clientY - box.top <= DOCK_HOVER_ZONE) { hoverShown.current = true; showDock(); }
  };
  const onDockLeave = () => {
    if (!hoverShown.current) return;
    hoverShown.current = false;
    if ((scroller.current?.scrollTop ?? 0) > DOCK_TOP_ZONE) setDock(prev => ({ ...prev, hidden: true, travel: 0 }));
  };
  // Enter と「次の入力欄へ進む」が通る共通の確定。失敗（保存の版の食い違いなど）では閉じず、書いた文を残す。
  const commitDraft = async (): Promise<DraftCommitResult> => {
    const plan = planDraftCommit(draftRef.current, textRef.current, composingRef.current);
    if (plan.kind === 'move') return 'moved';
    if (plan.kind === 'wait') return 'wait';
    return await props.onAdd(plan.frame, plan.text) ? 'committed' : 'failed';
  };
  const commitRef = useRef(commitDraft); commitRef.current = commitDraft;
  const registerCommit = props.registerCommit;
  useEffect(() => { registerCommit?.(() => commitRef.current()); return () => registerCommit?.(null); }, [registerCommit]);
  // 声: 録音を始めた時の案件と入力先（下書きの key）を固定し、文字が返った時に違えば捨てる（設計「声」）。
  // 入力欄が無い時は開くのを待つ。入力先が決まる前に文字が返った・取りやめた・開き直した時は入れない。
  const draftRef = useRef(draft); draftRef.current = draft;
  const [voiceReset, setVoiceReset] = useState(0);
  const voiceTarget = useRef<{ projectId: string; key: number | null } | null>(null);
  const startVoice = () => {
    const target = { projectId: props.projectId, key: draftRef.current?.key ?? null };
    voiceTarget.current = target;
    if (target.key !== null) return;
    void props.onOpenDraft().then(opened => {
      if (voiceTarget.current !== target) return;
      if (opened) { target.key = opened.key; return; }
      // 入力欄を開けなかった: 録音を止めて捨てる（声のボタンを作り直すと録音は破棄される）。
      voiceTarget.current = null; setVoiceReset(count => count + 1);
      props.onVoiceError('入力欄を開けなかったので、声の文は入れません');
    });
  };
  const voiceText = (value: string) => {
    const target = voiceTarget.current; voiceTarget.current = null;
    if (!target || target.key === null || target.projectId !== props.projectId || draftRef.current?.key !== target.key) return;
    setText(previous => previous ? `${previous} ${value}` : value);
  };
  // 開いた時の key でだけ空にする（開いた直後に返った声の文を、遅れた effect で消さない）。
  const clearedKey = useRef<number | null>(null);
  useEffect(() => {
    if (!draft || clearedKey.current === draft.key) return;
    clearedKey.current = draft.key; setText(''); input.current?.focus();
  }, [draft?.key]);
  const onDraftText = props.onDraftText;
  useEffect(() => { onDraftText?.(draft ? text : ''); }, [onDraftText, draft, text]);
  const { notes: numbered, draft: draftNumber } = numberedEditNotesWithDraft(doc, draft?.frame ?? null), open = openEditNoteIds(doc), requested = requestedNotes(doc);
  const current = activeRequestId(request), cancelId = requested[0]?.aiRequestId ?? null;
  const message = props.loading ? null : requested.length && current === null ? EDIT_NOTE_REQUEST_MESSAGES.stalled : request?.message ?? null;
  const onDraftKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isEscape(event.nativeEvent)) { event.preventDefault(); props.onCloseDraft(); return; }
    if (event.key !== 'Enter' || composing(event)) return;
    event.preventDefault();
    if (!draft) return;
    void commitDraft().then(result => { if (result === 'committed') props.onCloseDraft(); });
  };
  const onEditKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isEscape(event.nativeEvent)) { event.preventDefault(); setEditing(null); return; }
    if (event.key !== 'Enter' || composing(event) || !editing) return;
    event.preventDefault();
    const value = editing.text.trim();
    if (value) void props.onUpdate(editing.id, value).then(ok => { if (ok) setEditing(null); });
  };
  // 入力欄を開いている間は隠さない（N で開いた時も上へ出し、閉じた後もすぐには隠さない）。
  useEffect(() => { if (draft) setDock(prev => prev.hidden ? { ...prev, hidden: false, travel: 0 } : prev); }, [draft]);
  const dockHidden = dock.hidden && !draft;
  // 有料版の案内は、欄が見えている間に聞き、取れた 1 回だけ出す（閉じた後・隠して戻した後は聞き直さない。記録はメモリだけ）。
  // 取れない時（チュートリアルの判定待ちなど）は次の描き直しで聞き直す。取れるかの判定と起動 1 回の印は口の側が持つ。
  const offerTaken = useRef(false), [offer, setOffer] = useState(false);
  const { claimOffer, active } = props;
  useEffect(() => {
    if (offerTaken.current || !claimOffer || active === false) return;
    if (claimOffer()) { offerTaken.current = true; setOffer(true); }
  }, [claimOffer, active]);
  // 有料版の案内は一覧の送りの外（欄の下端に別の高さで置く）。送りの中だと、長い一覧で見えないまま枠を使い、低い欄では上の操作欄と重なる。
  return <div className="native-edit-notes-frame"><div ref={scroller} className="native-edit-notes" onScroll={onListScroll} onMouseMove={onPointerNearTop}>
    <div className="native-edit-notes-dock" data-dock={dockHidden ? 'hidden' : 'shown'} data-scrolled={dock.lastTop > 0 ? 'true' : undefined}
      onFocus={showDock} onMouseLeave={onDockLeave}>
      {/* 指示が増えても一覧の下まで送らずに押せるよう、依頼は欄のいちばん上に置く */}
      <section className="native-edit-notes-request" aria-label="AI への依頼">
        <button type="button" className="btn-primary native-edit-notes-send" disabled={busy || requested.length > 0 || open.length === 0} onClick={props.onRequest}>
          {requested.length > 0 ? `依頼中（${requested.length} 件）` : `✦ AI にまとめて依頼（未対応 ${open.length} 件）`}</button>
        <p className="native-edit-notes-hint">未対応の指示をまとめて AI タブの AI に渡します。AI は直した指示を「AI 対応済み」にします。</p>
        {message && <p className="native-edit-notes-message" role="status">{message}</p>}
        {cancelId && <button type="button" className="btn-ghost" disabled={busy} onClick={() => props.onCancelRequest(cancelId)}>前の依頼を取り消す</button>}
      </section>
      <div className="native-edit-notes-add">
        <button type="button" className="btn-tonal native-edit-notes-open" aria-keyshortcuts="N" disabled={!insert.ok || busy} onClick={() => void props.onOpenDraft().then(opened => { if (opened) input.current?.focus(); })}>● いま止めた位置に指示（N）</button>
        {props.voiceEnabled && props.active !== false && <VoiceNoteButton key={voiceReset} disabled={!insert.ok || busy} onStart={startVoice} onText={voiceText} onError={props.onVoiceError} />}
      </div>
      {!insert.ok && <p className="native-edit-notes-blocked">{insert.reason}</p>}
      {draft && <div className="native-edit-notes-draft">
        {draftNumber && <span className="native-edit-note-number" data-edit-note-draft-number>{draftNumber.number}</span>}
        <span className="native-edit-note-time">{formatNoteTime(draft.frame, doc.fps)}</span>
        <input ref={input} aria-label={`指示（${formatNoteTime(draft.frame, doc.fps)}）`} placeholder="ここに指示を入力（Enter で追加・Esc で取りやめ）" maxLength={2000}
          value={text} onChange={event => setText(event.target.value)} onKeyDown={onDraftKey}
          onCompositionStart={() => { composingRef.current = true; }} onCompositionEnd={() => { composingRef.current = false; }} />
      </div>}
    </div>
    <ol className="native-edit-notes-list" aria-label="指示の一覧">{numbered.map(({ note, number }) => {
      const flags = editNoteFlags(note, current);
      return <li key={note.id} data-edit-note-id={note.id} data-status={note.status} data-unplaced={flags.unplaced ? 'true' : undefined}
        aria-current={props.selectedId === note.id ? 'true' : undefined}>
        <button type="button" className="native-edit-note-jump" onClick={() => props.onPick(note.id)}>
          <span className="native-edit-note-number">{number}</span>
          <span className="native-edit-note-time">{formatNoteTime(note.frame, doc.fps)}</span>
          <span className="native-edit-note-state">{EDIT_NOTE_STATUS_LABEL[note.status]}</span>
        </button>
        {editing?.id === note.id
          ? <input aria-label={`指示 ${number} の書き直し`} autoFocus maxLength={2000} value={editing.text}
            onChange={event => setEditing({ id: note.id, text: event.target.value })} onKeyDown={onEditKey} />
          : <p className="native-edit-note-text">{note.text}</p>}
        {flags.unplaced && <p className="native-edit-note-flag is-danger">位置が特定できません（AI は直しません）</p>}
        {flags.changedAfterRequest && <p className="native-edit-note-flag">依頼の後に変更あり</p>}
        {note.aiSummary && <p className="native-edit-note-summary">AI: {note.aiSummary}</p>}
        <div className="native-edit-note-actions">
          {note.status === 'ai-done' && <button type="button" disabled={busy} onClick={() => void props.onStatus(note.id, 'confirmed')}>済</button>}
          {(note.status === 'ai-done' || note.status === 'confirmed') && <button type="button" disabled={busy} onClick={() => void props.onStatus(note.id, 'open')}>未対応に戻す</button>}
          <button type="button" disabled={busy} onClick={() => setEditing({ id: note.id, text: note.text })}>書き直す</button>
          <button type="button" disabled={busy} onClick={() => void props.onRemove(note.id)}>削除</button>
        </div>
      </li>;
    })}</ol>
  </div>
    {offer && <PaidOfferBand className="native-edit-notes-offer" text={NOTES_PAID_OFFER_TEXT} onDismiss={() => setOffer(false)} />}
  </div>;
}
