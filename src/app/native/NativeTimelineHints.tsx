import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { toolbarFit, TOOLBAR_FIT_INITIAL, type ToolbarFit } from './layoutBudget';

interface Hint { keys: readonly string[]; label: string }
interface Props {
  hints: readonly Hint[];
  /** 範囲の表示（「12–40 fr」）。キー案内とは別に、畳んでも残す。 */
  range?: ReactNode;
  onAll(): void;
}

/**
 * タイムライン下端のキー案内（2026-11-30 の添削 F12）。1 行に収まらない時は折り返さず、
 * 「すべてのキー」だけを残す。収まるかは幅の固定値ではなく実測（scrollWidth > clientWidth）で決め、
 * 戻す判定は退避を決めた瞬間の必要幅で行う（ツールバーの退避と同じ toolbarFit。境界で往復しない）。
 */
export function NativeTimelineHints({ hints, range, onAll }: Props) {
  const [fit, setFit] = useState<ToolbarFit>(TOOLBAR_FIT_INITIAL);
  const host = useRef<HTMLSpanElement | null>(null);
  const measure = useCallback(() => {
    const element = host.current; if (!element) return;
    const size = { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
    setFit(current => toolbarFit(current, size));
  }, []);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);
  // 中身（道具・範囲で変わる）が変わったら測り直す。退避・復帰の直後も、減った／戻った中身で測る。
  const key = hints.map(hint => hint.label).join('\n');
  useLayoutEffect(() => { measure(); }, [measure, key, !!range, fit.compact]);
  return <span ref={host} className="native-hints" data-hints-folded={fit.compact || undefined}>
    {range}
    {!fit.compact && hints.map(hint => <span key={hint.label} className="native-hint">{hint.keys.map((k, i) => <kbd key={i} className="native-key">{k}</kbd>)}{hint.label}</span>)}
    <button type="button" className="btn-ghost native-hint-all" aria-keyshortcuts="?" onClick={onAll}><kbd className="native-key" aria-hidden="true">?</kbd>すべてのキー</button>
  </span>;
}
