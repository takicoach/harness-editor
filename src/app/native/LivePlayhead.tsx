import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { throttledPlayhead, type PlayheadStore } from './playheadStore';
import { formatTimecode } from '../../shared/timecode';

/** 再生中に時刻を受け取る回数（1 秒あたり）。時刻の表示と、再生位置に追従する欄（字幕の一覧・プロパティ・アングルなど）。 */
export const LIVE_PLAYHEAD_HZ = 10;

const noSubscribe = () => () => {};

/**
 * 時刻の入れ物（playheadStore.ts）を 1 秒に hz 回までに間引いて読む。止まっている時・止まった瞬間は待たずに最新の値。
 * 入れ物が無い時（単体の試験など）は確定の値 committed をそのまま返す。
 */
export function useThrottledPlayhead(store: PlayheadStore | undefined, committed: number, hz = LIVE_PLAYHEAD_HZ): number {
  const view = useMemo(() => store ? throttledPlayhead(store, hz) : null, [store, hz]);
  const live = useSyncExternalStore(view ? view.subscribe : noSubscribe, view ? view.get : () => committed);
  return view ? live : committed;
}

/**
 * 再生位置から決まる値（使用箇所・アングルなど）を、その値が変わった時だけ描き直して読む。select は文字列・数値など同じ値なら === になる物を返す。
 * 入れ物が無い時は確定の値 committed で選ぶ。
 */
export function usePlayheadSelector<T>(store: PlayheadStore | undefined, committed: number, select: (frame: number) => T): T {
  return useSyncExternalStore(store ? store.subscribe : noSubscribe, () => select(store ? store.get() : committed));
}

/**
 * 再生位置に追従する欄を包む。親（NativeWorkspace）を描き直さずに、この中だけを 1 秒に数回描き直す。止まっている時は確定の値と同じ。
 */
export function LiveFrame({ store, frame, hz = LIVE_PLAYHEAD_HZ, active = true, children }: {
  store?: PlayheadStore; frame: number; hz?: number;
  /** 隠れている欄は false（購読せず、確定の値を渡す。表に出たら今の値から読む）。 */
  active?: boolean;
  children(frame: number): ReactNode;
}) {
  return <>{children(useThrottledPlayhead(active ? store : undefined, frame, hz))}</>;
}

/** タイムラインの左上の時刻（追加の編集配置）。この文字だけが 1 秒に数回描き直す。 */
export function LiveTimecodeText({ store, frame, fps, dropFrame }: { store?: PlayheadStore; frame: number; fps: number; dropFrame: boolean }) {
  return formatTimecode(useThrottledPlayhead(store, frame), fps, dropFrame);
}
