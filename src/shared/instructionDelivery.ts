/**
 * 画面のボタンの依頼を AI へ届ける時の状態（設計 3.3）。サーバー（受け箱の記録の delivery）と画面（依頼の状態の表示）で同じ形と文言を使う。
 * 貼るだけの依頼は入力欄に残って次の入力と混ざる（実物で確認）ので、受け箱で待たせ、届けてよい時だけ「貼って送信（Enter）」まで行う。
 */
import type { InstructionRecord } from './types';

/**
 * 待っている理由。permission: AI が確認・選択の画面を出している／previous: Codex の前の依頼が終わっていない／
 * draft: 入力欄に書きかけがある（入力欄が空と言えない）／unknown: AI の状態が分からない。
 */
export type InstructionDeliveryReason = 'permission' | 'previous' | 'draft' | 'unknown';

export interface InstructionDelivery {
  /** waiting: 受け箱で待っている（まだ端末に入れていない）。delivered: 入力欄に入れた。 */
  state: 'waiting' | 'delivered';
  /** 待っている理由。届ける順番を決める前（受け付けた直後）は null。 */
  reason: InstructionDeliveryReason | null;
  /** 入れた後に送信（Enter）まで送ったか。false は、送る直前に条件が崩れて利用者の Enter を待っている。 */
  submitted: boolean;
}

/** 待っている理由の文（専門用語を使わない）。 */
export const DELIVERY_WAIT_MESSAGES: Readonly<Record<InstructionDeliveryReason, string>> = {
  permission: 'AI が確認を待っています。AI タブで答えてください',
  previous: '前の依頼が終わるのを待っています',
  draft: '入力欄に書きかけがあります。AI タブで確かめてください',
  unknown: 'AI の様子が分からないため、待っています。AI タブで AI が動いているか確かめてください',
};
export const DELIVERY_TEXT = {
  queued: '届ける順番を待っています',
  delivered: 'AI に届きました',
  needsEnter: 'AI の入力欄に入れました。AI タブで Enter を押して送ってください',
  forceButton: '今すぐ届ける',
  forceHelp: 'AI が前の依頼の終わりを知らせていない時に押してください',
} as const;

/** 依頼の状態の大きな区切り（画面の見出し）。 */
export type InstructionPhaseLabel = '待っています' | '届きました' | '送信待ち（AI タブで Enter）' | '作業中' | '終わりました' | '失敗';

export interface InstructionStateView {
  label: InstructionPhaseLabel;
  /** 理由や次の手（無ければ null）。 */
  message: string | null;
  /** 「今すぐ届ける」を出すか（Codex の前の依頼待ちだけ）。 */
  canForce: boolean;
}

/** 受け箱の記録から、画面に出す状態を作る。delivery の無い記録（編集指示の貼り付け・古い記録）は今までどおり「送信待ち」。 */
export function instructionStateView(record: Pick<InstructionRecord, 'status' | 'delivery'>): InstructionStateView {
  if (record.status === 'processing') return { label: '作業中', message: null, canForce: false };
  if (record.status === 'done') return { label: '終わりました', message: null, canForce: false };
  if (record.status === 'failed') return { label: '失敗', message: null, canForce: false };
  const delivery = record.delivery;
  if (delivery?.state === 'waiting') {
    return { label: '待っています', message: delivery.reason ? DELIVERY_WAIT_MESSAGES[delivery.reason] : DELIVERY_TEXT.queued, canForce: delivery.reason === 'previous' };
  }
  if (delivery?.state === 'delivered') {
    return delivery.submitted ? { label: '届きました', message: DELIVERY_TEXT.delivered, canForce: false }
      : { label: '送信待ち（AI タブで Enter）', message: DELIVERY_TEXT.needsEnter, canForce: false };
  }
  return { label: '送信待ち（AI タブで Enter）', message: null, canForce: false };
}
