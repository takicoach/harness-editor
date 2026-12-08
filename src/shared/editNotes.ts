/** 編集指示（仕上げ）の依頼の見え方。サーバー（server/editNoteRequests.ts）と画面（app/native/editNotesApi.ts）が同じ型を使う。 */
export type EditNoteDeliveryAction = 'launched' | 'submitted' | 'queued' | 'pasted';
/** done は AI が対応済み・理由つきの open で返した後。reverted は依頼中の指示がなくなったが AI からの返りが 1 件も無い（元に戻した・書き直した）。 */
export type EditNoteRequestState = 'launching' | 'queued' | 'sent' | 'stalled' | 'cancelled' | 'done' | 'reverted';
/** 送り方の理由（server/aiDelivery.ts の判定）。input-dirty は「入力欄にほかの文が残っているかもしれない」ので貼るだけにした。codex は「フックの無い AI（Codex・Antigravity）なので貼るだけ」。 */
export type EditNoteDeliveryReason = 'not-running' | 'idle' | 'working' | 'permission' | 'codex' | 'unknown-state' | 'draft' | 'input-dirty'
  | 'session-changed' | 'other-screen' | 'other-project-working';
export interface EditNoteRequestView {
  id: string;
  projectId: string;
  state: EditNoteRequestState;
  /** 実際にしたこと（設計: 応答で返す）。 */
  action: EditNoteDeliveryAction;
  /** その送り方にした理由（貼るだけ・保留の見分けに使う）。分からない時は null。 */
  reason: EditNoteDeliveryReason | null;
  message: string;
  noteIds: string[];
  /** まだ依頼中（requested）の指示の数。 */
  remaining: number;
}
export const EDIT_NOTE_REQUEST_MESSAGES = {
  launching: 'AI を起動しています。起動すると直し始めます',
  launched: 'AI を起動して依頼しました。AI が直し始めます',
  submitted: 'AI に依頼しました。AI が直し始めます',
  queuedWorking: 'AI の作業が終わり次第、自動で依頼します',
  queuedPermission: 'AI が許可の確認を待っています。終わり次第、自動で依頼します',
  queuedDraft: 'AI の入力欄に書きかけの文があります。書きかけを送ると、続けて依頼します。消した時は少し後に入力欄へ貼ります',
  pasted: 'AI の入力欄に貼りました。AI タブで Enter を押してください',
  pastedUnsure: 'AI の入力欄にほかの文が残っているかもしれません。入力欄の中身を確かめてから Enter を押してください',
  stalled: '依頼が止まっています。AI タブで続きを頼むか、取り消してください',
  done: '依頼した指示はすべて返ってきました',
  reverted: '依頼した指示は、元に戻されたか書き直されました',
  draftRefused: 'AI の入力欄に書きかけの文があります。送るか消して Enter を押してから、もう一度押してください',
} as const;
