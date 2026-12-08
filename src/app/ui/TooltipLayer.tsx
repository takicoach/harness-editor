/**
 * ツールチップの層（Orca の型を取り入れる 束 F0）。画面の根に 1 つ置くと、`data-tooltip` を持つ要素すべてに効く（要素ごとの部品は要らない）。
 *   <button aria-label="設定" data-tooltip="設定" data-shortcut="⌘ ," data-tooltip-side="right">…</button>
 * - 乗せて 600ms で出る。キーボードで焦点が移った時はすぐ出る（マウスで押して移った時は出さない）。
 * - `data-shortcut` があればキーの札（KeyCombo）を添える。`data-tooltip-side` は top / bottom（既定）/ left / right。入らなければ反対側へ。
 * - `data-tooltip-live` は、スクロール可能な素材操作欄で説明文とキーフォーカス時の位置を追従させる。
 * - 色は反転（地 = 文字色、文字 = 地の色）、角 4px、11.5px。動きは付けない（持ち主の決まり）。
 * 旧来の `data-tip`（native.css の ::after の札）はそのまま。新しく付ける所は data-tooltip を使う。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyCombo } from './KeyCombo';

export { KeyCombo, splitKeys, type KeyComboProps } from './KeyCombo';

export const TOOLTIP_DELAY_MS = 600;
const GAP = 6;
const EDGE = 4;

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';
interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }

const OPPOSITE: Record<TooltipSide, TooltipSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

/** 要素の箱と札の大きさから、札の左上と実際の向きを決める（入らない向きは反対側へ、端からははみ出さない）。 */
export function placeTooltip(anchor: Box, size: { width: number; height: number }, side: TooltipSide, viewport: { width: number; height: number }) {
  const at = (where: TooltipSide) => where === 'top' ? { left: anchor.left + anchor.width / 2 - size.width / 2, top: anchor.top - GAP - size.height }
    : where === 'bottom' ? { left: anchor.left + anchor.width / 2 - size.width / 2, top: anchor.bottom + GAP }
      : where === 'left' ? { left: anchor.left - GAP - size.width, top: anchor.top + anchor.height / 2 - size.height / 2 }
        : { left: anchor.right + GAP, top: anchor.top + anchor.height / 2 - size.height / 2 };
  const fits = (where: TooltipSide, point: { left: number; top: number }) => where === 'top' ? point.top >= EDGE
    : where === 'bottom' ? point.top + size.height <= viewport.height - EDGE
      : where === 'left' ? point.left >= EDGE : point.left + size.width <= viewport.width - EDGE;
  let chosen = side, point = at(side);
  if (!fits(side, point) && fits(OPPOSITE[side], at(OPPOSITE[side]))) { chosen = OPPOSITE[side]; point = at(chosen); }
  return {
    left: Math.round(clamp(point.left, EDGE, viewport.width - EDGE - size.width)),
    top: Math.round(clamp(point.top, EDGE, viewport.height - EDGE - size.height)),
    side: chosen,
  };
}

const SIDES = new Set<TooltipSide>(['top', 'bottom', 'left', 'right']);
const tooltipOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('[data-tooltip]') : null;

interface Shown { el: HTMLElement; text: string; shortcut: string | null; side: TooltipSide; via: 'hover' | 'focus' }

/** 層は 1 つだけ働く（2 つ置かれても後のものは何もしない）。 */
let owner: symbol | null = null;

export function TooltipLayer() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (owner) return;
    const me = Symbol('tooltip-layer');
    owner = me;
    setActive(true);
    return () => { if (owner === me) owner = null; setActive(false); };
  }, []);
  return active ? <TooltipEngine /> : null;
}

function TooltipEngine() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number; side: TooltipSide } | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const state = useRef({ timer: 0, hovered: null as HTMLElement | null, keyboard: false, shown: null as Shown | null });
  state.current.shown = shown;

  const clearTimer = () => { window.clearTimeout(state.current.timer); state.current.timer = 0; };
  const hide = useCallback(() => { clearTimer(); setShown(null); setPlace(null); }, []);
  const show = useCallback((el: HTMLElement, via: Shown['via']) => {
    clearTimer();
    const text = el.getAttribute('data-tooltip')?.trim();
    if (!text || !el.isConnected) return;
    const side = el.getAttribute('data-tooltip-side') as TooltipSide | null;
    setPlace(null);
    setShown({ el, text, shortcut: el.getAttribute('data-shortcut')?.trim() || null, side: side && SIDES.has(side) ? side : 'bottom', via });
  }, []);

  useEffect(() => {
    const s = state.current;
    const over = (event: MouseEvent) => {
      const el = tooltipOf(event.target);
      if (el === s.hovered) return;
      s.hovered = el;
      clearTimer();
      if (s.shown?.via === 'hover' && s.shown.el !== el) hide();
      if (el) s.timer = window.setTimeout(() => show(el, 'hover'), TOOLTIP_DELAY_MS);
    };
    const out = (event: MouseEvent) => {
      const from = tooltipOf(event.target);
      if (!from || from === tooltipOf(event.relatedTarget)) return;
      if (s.hovered === from) { s.hovered = null; clearTimer(); }
      if (s.shown?.el === from && s.shown.via === 'hover') hide();
    };
    const pressed = () => { s.keyboard = false; hide(); };
    const key = (event: KeyboardEvent) => { s.keyboard = true; if (event.key === 'Escape') hide(); };
    const focusIn = (event: FocusEvent) => {
      const el = tooltipOf(event.target);
      if (el && s.keyboard && event.target === el) show(el, 'focus');
    };
    const focusOut = (event: FocusEvent) => { if (s.shown?.via === 'focus' && s.shown.el === event.target) hide(); };
    // ホバーの札は従来どおり閉じる。指定されたボタンは、Tab に伴うスクロール後も
    // 同じボタンにフォーカスがあり、操作欄に残っている場合だけ位置を更新する。
    const scrolled = (event: Event) => {
      const current = s.shown;
      if (!current) return;
      if (current.via === 'focus' && current.el.hasAttribute('data-tooltip-live') && document.activeElement === current.el) {
        const container = event.target;
        if (container instanceof Element && container.contains(current.el)) {
          const clip = container.getBoundingClientRect(), anchor = current.el.getBoundingClientRect();
          if (anchor.bottom <= clip.top || anchor.top >= clip.bottom
            || anchor.right <= clip.left || anchor.left >= clip.right) { hide(); return; }
        }
        setShown(value => value?.el === current.el && value.via === 'focus' ? { ...value } : value);
        return;
      }
      setShown(null); setPlace(null);
    };
    const wheel = () => { if (s.shown?.el.hasAttribute('data-tooltip-live')) hide(); };
    document.addEventListener('mouseover', over, true);
    document.addEventListener('mouseout', out, true);
    document.addEventListener('pointerdown', pressed, true);
    document.addEventListener('mousedown', pressed, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('focusin', focusIn, true);
    document.addEventListener('focusout', focusOut, true);
    document.addEventListener('scroll', scrolled, true);
    document.addEventListener('wheel', wheel, { capture: true, passive: true });
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
    return () => {
      clearTimer();
      document.removeEventListener('mouseover', over, true);
      document.removeEventListener('mouseout', out, true);
      document.removeEventListener('pointerdown', pressed, true);
      document.removeEventListener('mousedown', pressed, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('focusin', focusIn, true);
      document.removeEventListener('focusout', focusOut, true);
      document.removeEventListener('scroll', scrolled, true);
      document.removeEventListener('wheel', wheel, true);
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', hide);
    };
  }, [hide, show]);

  // 出している間に要素が消えた・data-tooltip が外れたら消す（メニューが閉じた時など）。
  useEffect(() => {
    if (!shown) return;
    const observer = new MutationObserver(() => {
      const text = shown.el.getAttribute('data-tooltip')?.trim();
      if (!shown.el.isConnected || text === undefined) { hide(); return; }
      if (!shown.el.hasAttribute('data-tooltip-live') || text === shown.text) return;
      if (!text) { hide(); return; }
      setShown(value => value?.el === shown.el && value.text !== text ? { ...value, text } : value);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tooltip'] });
    return () => observer.disconnect();
  }, [shown, hide]);

  useLayoutEffect(() => {
    if (!shown || !tip.current) return;
    const size = tip.current.getBoundingClientRect();
    setPlace(placeTooltip(shown.el.getBoundingClientRect(), { width: size.width, height: size.height }, shown.side,
      { width: window.innerWidth, height: window.innerHeight }));
  }, [shown]);

  if (!shown) return null;
  return createPortal(
    <div ref={tip} className="ui-tooltip" role="tooltip" data-side={place?.side ?? shown.side}
      style={{ left: place?.left ?? 0, top: place?.top ?? 0, visibility: place ? undefined : 'hidden' }}>
      <span className="ui-tooltip-text">{shown.text}</span>
      {shown.shortcut && <KeyCombo keys={shown.shortcut} />}
    </div>,
    document.body,
  );
}
