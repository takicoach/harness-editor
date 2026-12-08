import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { isEscape } from './keyboard';
import { Icon, type IconName } from '../Icon';
import './native-context-menu.css';

export type MenuPoint = { x: number; y: number };
const navigationKeys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
export function contextMenuOwnsKey(key: string): boolean {
  return isEscape({key, isComposing:false}) || navigationKeys.includes(key) ||
    ['Tab', 'Enter', 'Space', ' '].includes(key);
}

export interface NativeContextMenuItem {
  label: string;
  run(): void;
  disabled?: boolean;
  disabledReason?: string;
  checked?: boolean;
  radio?: boolean;
  swatch?: string;
  /** 左に出す印（素材の行のメニューなど。束 C の O11）。 */
  icon?: IconName;
  divider?: boolean;
  shortcut?: string;
  ariaShortcut?: string;
  matchesShortcut?(event: globalThis.KeyboardEvent): boolean;
}

type Size = { width: number; height: number };
export function contextMenuPosition(point: MenuPoint, menu: Size, viewport: Size) {
  const axis = (start: number, length: number, end: number) =>
    Math.max(8, Math.min(end - length - 8, start + length + 8 <= end ? start : start - length));
  return { left: axis(point.x, menu.width, viewport.width), top: axis(point.y, menu.height, viewport.height) };
}

export function NativeContextMenu({ id, label, point, items, trigger, scrollAnchor, ignoreScroll, compact, flat, onDismiss }: {
  id?: string;
  label: string;
  point: MenuPoint;
  items: readonly NativeContextMenuItem[];
  trigger?: HTMLElement | null;
  scrollAnchor?: HTMLElement;
  ignoreScroll?(event: Event): boolean;
  compact?: boolean;
  flat?: boolean;
  onDismiss(restoreFocus: boolean): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const available = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);

  useLayoutEffect(() => {
    const panel = menu.current!;
    const openingScroll = scrollAnchor && { left: scrollAnchor.scrollLeft, top: scrollAnchor.scrollTop };
    const place = () => {
      const pos = contextMenuPosition(point, panel.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
      panel.style.left = pos.left + 'px';
      panel.style.top = pos.top + 'px';
    };
    place();
    (available()[0] ?? panel).focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !trigger?.contains(target)) dismiss.current(false);
    };
    const scrollAway = (event: Event) => {
      if (event.type === 'scroll' && ignoreScroll?.(event)) return;
      // A pending scroll event from before the menu opened can arrive after its focus is set.
      if (event.type === 'scroll' && event.target === scrollAnchor && openingScroll &&
          scrollAnchor.scrollLeft === openingScroll.left && scrollAnchor.scrollTop === openingScroll.top) return;
      if (!(event.target instanceof Node) || !panel.contains(event.target)) dismiss.current(false);
    };
    window.addEventListener('resize', place);
    window.addEventListener('wheel', scrollAway, {capture:true,passive:true});
    window.addEventListener('scroll', scrollAway, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('wheel', scrollAway, true);
      window.removeEventListener('scroll', scrollAway, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [point.x, point.y, label, trigger, scrollAnchor, ignoreScroll]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') { onDismiss(false); return; }
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (isEscape(event.nativeEvent)) { event.preventDefault(); onDismiss(true); return; }
    const shortcut = contextMenuOwnsKey(event.key) ? undefined :
      items.find(item => !item.disabled && item.matchesShortcut?.(event.nativeEvent));
    if (shortcut) {
      event.preventDefault();
      if (!event.repeat) activate(shortcut);
      return;
    }
    if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) {
      event.preventDefault(); event.target.click(); return;
    }
    if (!navigationKeys.includes(event.key)) return;
    event.preventDefault();
    const buttons = available();
    const index = buttons.findIndex(button => button === document.activeElement);
    const last = buttons.length - 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last :
      event.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? last : index - 1;
    buttons[next]?.focus();
  };
  const activate = (item: NativeContextMenuItem) => { onDismiss(true); item.run(); };
  return createPortal(<div ref={menu} id={id} className="native-context-menu" data-compact={compact || undefined} data-flat={flat || undefined} role="menu" aria-label={label} tabIndex={-1}
    onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown}>
    {items.map(item => <button key={item.label} type="button" tabIndex={-1} className="native-context-item"
      data-divider={item.divider || undefined} role={item.radio ? 'menuitemradio' : item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={item.checked} aria-keyshortcuts={item.ariaShortcut} disabled={item.disabled}
      title={item.disabledReason} aria-description={item.disabledReason}
      onClick={() => activate(item)}>
      <span className="native-context-label">
        {item.swatch && <span className="native-context-swatch" aria-hidden="true" style={{backgroundColor:item.swatch}} />}
        {item.icon && <Icon name={item.icon} size={15} className="native-context-icon" />}
        {item.label}
      </span>
      {item.shortcut && <kbd className="native-context-shortcut" aria-hidden="true">{item.shortcut}</kbd>}
    </button>)}
  </div>, document.body);
}
