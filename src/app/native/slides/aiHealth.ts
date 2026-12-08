import type { InstructionStatus } from '../../../shared/types';
import { DELIVERY_TEXT, DELIVERY_WAIT_MESSAGES, type InstructionDelivery } from '../../../shared/instructionDelivery';

/** 作業中のまま、この時間なにも進まなければ「止まっている」とみなす。 */
export const SLIDES_AI_STALL_MS = 5 * 60 * 1000;
/** deliver: 「今すぐ届ける」（Codex の前の依頼待ちだけ。設計 3.3）。 */
export type SlidesAiAction = 'reconnect' | 'resume' | 'paste' | 'deliver';
export interface SlidesAiRecord { id: string; status: InstructionStatus; reply: string | null; createdAt: number; updatedAt: number; delivery?: InstructionDelivery }
export interface SlidesAiHealth { state: 'checking' | 'idle' | 'offline' | 'waiting' | 'working' | 'stalled' | 'failed' | 'done'; message: string; actions: SlidesAiAction[] }
/**
 * AI の欄に出す状態と案内。lastProgressAt は生成の進み（構成案が届いた・ページができた等）を見た時刻。
 * 止まったときの戻り方は画面の操作だけ（再接続・続きから作る・貼り付けに切り替える）にし、設定ファイルの手直しは求めない。
 */
export function slidesAiHealth(input: { connected: boolean | null; record: SlidesAiRecord | null; lastProgressAt: number | null; now: number }): SlidesAiHealth {
  const { connected, record, now } = input, active = !!record && (record.status === 'pending' || record.status === 'processing');
  if (record?.status === 'failed') return { state: 'failed', message: `AI の作業が止まりました（${record.reply ?? '理由は返っていません'}）。作った分は保存されています。`,
    actions: connected === false ? ['reconnect', 'paste'] : ['resume', 'paste'] };
  if (connected === false) return { state: 'offline', actions: ['reconnect', 'paste'], message: active
    ? 'AI がつながっていません。AI の画面で起動を確かめてください。貼った依頼は、AI が起動し直したら頼み直してください。'
    : 'AI がつながっていません。下の AI の画面で起動を確かめるか、「貼り付けに切り替える」で続けてください。' };
  if (record && active) {
    if (record.status === 'pending') {
      // 届け方の状態（設計 3.3）: 受け箱で待っている（理由つき）・送信まで届けた。どちらでもない（古い記録・送る直前に条件が崩れた）時は利用者の Enter を頼む。
      const delivery = record.delivery;
      if (delivery?.state === 'waiting') return { state: 'waiting', actions: delivery.reason === 'previous' ? ['deliver'] : [],
        message: `AI に届けるのを待っています。${delivery.reason ? DELIVERY_WAIT_MESSAGES[delivery.reason] : DELIVERY_TEXT.queued}。` };
      if (delivery?.state === 'delivered' && delivery.submitted) return { state: 'waiting', message: `${DELIVERY_TEXT.delivered}。`, actions: [] };
      return { state: 'waiting', message: 'AI の入力欄に依頼を入れました。確かめて Enter で送ってください。', actions: [] };
    }
    if (now - Math.max(record.updatedAt, input.lastProgressAt ?? 0) > SLIDES_AI_STALL_MS)
      return { state: 'stalled', message: '5 分以上進んでいません。利用枠を使い切ったか、接続が切れた可能性があります。作った分は保存されています。', actions: ['reconnect', 'resume', 'paste'] };
    return { state: 'working', message: 'AI が作業中です。進み具合は左の「台本から作る」に出ます。', actions: [] };
  }
  if (connected === null) return { state: 'checking', message: 'AI の接続を確かめています。', actions: [] };
  if (record?.status === 'done') return { state: 'done', message: `AI の作業が終わりました${record.reply ? `（${record.reply}）` : ''}。`, actions: [] };
  return { state: 'idle', message: 'AI はつながっています。左の「台本から作る」から頼めます（依頼は AI が受け付けられる時に届きます）。', actions: [] };
}
