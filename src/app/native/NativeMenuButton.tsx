// src/app/native/NativeMenuButton.tsx
import { isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { ThemePreference } from '../../core/theme';
import { Icon, type IconName } from '../Icon';
import { KeyCombo } from '../ui/KeyCombo';
import { isEscape } from './keyboard';

export interface NativeMenuItem {
  label: string;
  /** 押した時の処理。submenu を持つ項目では使わない（押すと子の一覧を開く）。 */
  run?(): void;
  disabled?: boolean;
  /** 渡すと選ぶ項目（menuitemradio）になる。同じ group の中で 1 つだけ true にする。選んでいる印は右端の check。 */
  checked?: boolean;
  /** この項目の前に区切りの線を引く。 */
  separatorBefore?: boolean;
  /** 小見出し（テーマ・「次に頼む AI」など、項目のまとまりの名前）。 */
  groupLabel?: string;
  testId?: string;
  /** 左の印（15px・補助色）。印の名前か、AI の印のような部品。 */
  icon?: IconName | ReactElement;
  /** 右端のキーの札（"⌘ ," のような空白区切りかキーの並び）。読み上げ名には入れない。 */
  shortcut?: string | readonly string[];
  /** 外のページ（ブラウザ）を開く項目。右端に external の印。 */
  external?: boolean;
  /** 子の一覧（右端に ›）。関数なら開くたびに作る（localStorage の一覧など）。 */
  submenu?: readonly NativeMenuItem[] | (() => readonly NativeMenuItem[]);
  /** 右端に添える小さな部品（使用率の棒・「入れる」など）。読み上げ名には入れない。 */
  trailing?: ReactNode;
  /** 読み上げ名を label と変える時（「Codex を入れる」など）。 */
  ariaLabel?: string;
}

interface Props {
  /** 押すボタンのアクセシブル名（アイコンだけの時もこれが名前になる）。 */
  label: string;
  /** ボタンの中身。渡さなければ label の文字。 */
  children?: ReactNode;
  items: readonly NativeMenuItem[];
  className?: string;
  /** メニューの寄せ（ボタンの右端にそろえるか左端か）。 */
  align?: 'start' | 'end';
  /** メニューを出す側（下端の帯では上）。 */
  side?: 'bottom' | 'top';
  disabled?: boolean;
  title?: string;
  /** ボタンに付ける属性（data-tutorial・data-tooltip など）。 */
  buttonProps?: Record<string, string | undefined>;
  /** 開いた・閉じた時（開く時に一覧を読み直すなど）。 */
  onOpenChange?(open: boolean): void;
}

const ROW_ITEMS = ':scope > .native-menu-row > [role^=menuitem]:not(:disabled)';
const submenuItems = (item: NativeMenuItem) => typeof item.submenu === 'function' ? item.submenu() : item.submenu ?? [];

/**
 * 押すと項目の一覧を開くボタン（上の帯の「…」・ホームの「新しく作る」・下端の帯の AI の切り替え。束 A O3）。
 * 項目は左に印・右にキーの札／外部の印／›／選んでいる check。区切りと小見出し。
 * 外を押す・Esc・Tab で閉じる。上下の矢印・Home・End で項目を移り、Esc で閉じたらボタンへ焦点を戻す。
 * 子の一覧は → か押す・乗せるで開き、← か Esc で親の項目へ戻る。出入りに動きは付けない（持ち主の決まり）。
 * 親を押しても閉じない（開くだけ）。マウスは乗せる→押すの順に届くので、押して開閉すると乗せて開いた直後に閉じてしまう。
 */
export function NativeMenuButton({ label, children, items, className = '', align = 'end', side = 'bottom', disabled = false, title, buttonProps, onOpenChange }: Props) {
  const [open, setOpenState] = useState(false);
  /** 開いている子の一覧の親（項目の添字）。 */
  const [sub, setSub] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), menuId = useId();
  const subRef = useRef<number | null>(null);
  subRef.current = sub;
  const setOpen = (next: boolean) => { setOpenState(next); if (!next) setSub(null); onOpenChange?.(next); };
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role=menu] [role^=menuitem]:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpenRef.current(false); };
    const escape = (event: KeyboardEvent) => {
      if (!isEscape(event)) return;
      // 開いている間の Esc はメニューを閉じるだけにする（タイムラインの選択解除などへ届かせない）。
      event.stopImmediatePropagation(); event.preventDefault();
      const parent = subRef.current;
      if (parent !== null) { setSub(null); root.current?.querySelector<HTMLButtonElement>(`[data-sub-parent="${parent}"]`)?.focus(); return; }
      setOpenRef.current(false); trigger.current?.focus();
    };
    window.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  }, [open]);
  // 子の一覧を開いたら最初の項目へ。
  useEffect(() => {
    if (sub === null) return;
    root.current?.querySelector<HTMLButtonElement>(`.native-menu-sub [role^=menuitem]:not(:disabled)`)?.focus();
  }, [sub]);
  const move = (event: React.KeyboardEvent) => {
    if (event.key === 'Tab') { setOpen(false); return; }
    const menu = (event.target as HTMLElement).closest<HTMLElement>('[role=menu]');
    if (!menu) return;
    const inSub = menu.classList.contains('native-menu-sub');
    if (event.key === 'ArrowLeft' && inSub) {
      event.preventDefault(); event.stopPropagation();
      const parent = sub;
      setSub(null);
      root.current?.querySelector<HTMLButtonElement>(`[data-sub-parent="${parent}"]`)?.focus();
      return;
    }
    if (event.key === 'ArrowRight' && !inSub) {
      const index = (event.target as HTMLElement).getAttribute('data-sub-parent');
      if (index !== null) { event.preventDefault(); setSub(Number(index)); }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const list = [...menu.querySelectorAll<HTMLButtonElement>(ROW_ITEMS)];
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : event.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
    list[next]!.focus();
  };
  const choose = (item: NativeMenuItem) => { setOpen(false); trigger.current?.focus(); item.run?.(); };
  const renderRows = (list: readonly NativeMenuItem[], nested: boolean) => list.map((item, index) => {
    const hasSub = !nested && item.submenu !== undefined;
    return <div key={`${item.label}-${index}`} role="none" className="native-menu-row"
      onPointerEnter={nested ? undefined : () => setSub(hasSub && !item.disabled ? index : null)}>
      {item.separatorBefore && <div className="native-menu-sep" role="separator" />}
      {item.groupLabel && <div className="native-menu-group" aria-hidden="true">{item.groupLabel}</div>}
      <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        aria-label={item.ariaLabel} aria-haspopup={hasSub ? 'menu' : undefined} aria-expanded={hasSub ? sub === index : undefined}
        className="native-menu-item" disabled={item.disabled} data-testid={item.testId}
        data-sub-parent={hasSub ? index : undefined}
        onClick={() => { if (hasSub) setSub(index); else choose(item); }}>
        {item.icon !== undefined && <span className="native-menu-icon" aria-hidden="true">
          {isValidElement(item.icon) ? item.icon : <Icon name={item.icon as IconName} size={15} />}
        </span>}
        <span className="native-menu-label">{item.label}</span>
        {item.trailing !== undefined && <span className="native-menu-trailing" aria-hidden="true">{item.trailing}</span>}
        {item.shortcut !== undefined && <span className="native-menu-shortcut" aria-hidden="true"><KeyCombo keys={item.shortcut} /></span>}
        {item.external && <span className="native-menu-mark" aria-hidden="true"><Icon name="external" size={13} /></span>}
        {hasSub && <span className="native-menu-mark" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>}
        {item.checked !== undefined && <span className="native-menu-mark native-menu-check" aria-hidden="true">{item.checked && <Icon name="check" size={14} />}</span>}
      </button>
      {hasSub && sub === index && <div className="native-menu-list native-menu-sub" role="menu" aria-label={item.label} data-align={align}>
        {renderRows(submenuItems(item), true)}
      </div>}
    </div>;
  });
  return <div className={`native-menu ${className}`.trim()} ref={root} data-open={open ? 'true' : undefined}>
    <button ref={trigger} type="button" aria-label={children ? label : undefined} title={title} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? menuId : undefined} disabled={disabled} {...buttonProps}
      onClick={() => setOpen(!open)}
      onKeyDown={event => { if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setOpen(true); } }}>
      {children ?? label}
    </button>
    {open && <div className="native-menu-list" id={menuId} role="menu" aria-label={label} data-align={align} data-side={side} onKeyDown={move}>
      {renderRows(items, false)}
    </div>}
  </div>;
}

export const THEME_ITEMS: ReadonlyArray<{ value: ThemePreference; label: string; icon: IconName }> = [
  { value: 'system', label: 'システムに合わせる', icon: 'monitor' }, { value: 'light', label: 'ライト', icon: 'sun' }, { value: 'dark', label: 'ダーク', icon: 'moon' },
];
/** 「…」メニューのテーマの 3 択（ホームと作業画面で同じ並び）。 */
export function themeMenuItems(preference: ThemePreference, onTheme: (preference: ThemePreference) => void): NativeMenuItem[] {
  return THEME_ITEMS.map((item, index) => ({ label: item.label, icon: item.icon, checked: preference === item.value, run: () => onTheme(item.value), separatorBefore: index === 0, groupLabel: index === 0 ? 'テーマ' : undefined }));
}
