import { preparingName } from './NativePreparingButton';
// src/app/native/NativeSegmented.tsx
import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

export interface SegmentItem<T extends string> {
  value: T;
  label: ReactNode;
  name?: string;
  title?: string;
  key?: string;
  disabled?: boolean;
  draggable?: boolean;
  controls?: string;
  tip?: string;
  shortcut?: string;
  menuShortcut?: {shortcut: string; ariaShortcut: string};
  menuHint?: string;
  slotId?: string;
  tooltipId?: string;
  onInvoke?: () => void;
  preparing?: boolean;
}

interface Props<T extends string> {
  /** 指示器の測り直しは value 変化・件数変化・host のリサイズで行う。件数を変えずにラベル（＝ボタン幅）だけ差し替える items を渡す場合は、value も変えるか key で remount すること。 */
  items: ReadonlyArray<SegmentItem<T>>;
  /** null はどのボタンも選択状態にしない（AI 表示中のタブ列。選択を偽装しないため）。 */
  value: T | null;
  onChange(value: T): void;
  /** aria-label。画面内で一意にする（「モード」「左パネル」「工具」など）。 */
  label: string;
  /** tablist＝パネルを切り替える／radiogroup＝排他の選択肢／group＝ナビ（aria-current=page）。 */
  role?: 'tablist' | 'radiogroup' | 'group';
  className?: string;
  disabled?: boolean;
  /** 並びの向き。vertical は ↑ ↓ で移動し（← → はワークスペースのコマ送りへ流す）、aria-orientation=vertical を付ける。既定 horizontal。 */
  orientation?: 'horizontal' | 'vertical';
  tipSide?: 'left' | 'right';
  /** 補足の説明（無効の理由など）の要素 id。aria-describedby に渡す。 */
  describedBy?: string;
}

/**
 * 選択中のボタンは data-selected で面と文字の色を切り替える。
 * - roving tabindex: 選択中だけ Tab 停止点。← → Home End で移動＝選択（WAI-ARIA tabs / radio パターン。縦向きは ↑ ↓）
 * - 矢印キーは stopPropagation でワークスペースのコマ送りへ流さない
 */
export function NativeSegmented<T extends string>({ items, value, onChange, label, role = 'radiogroup', className = '', disabled = false, orientation = 'horizontal', tipSide, describedBy }: Props<T>) {
  const root = useRef<HTMLDivElement>(null);
  const enabled = items.filter(item => !item.disabled);
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const actionIndex = enabled.findIndex(item => item.onInvoke && item.value === event.currentTarget.dataset.value);
    const index = actionIndex >= 0 ? actionIndex : enabled.findIndex(item => item.value === value);
    const [forward, backward] = orientation === 'vertical' ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
    const step = event.key === forward ? 1 : event.key === backward ? -1 : 0;
    // value===null（選択なし・AI 表示中）では停止点が先頭にあるので、矢印は端から動き出す。
    // index が -1 のまま回すと ArrowLeft が末尾の 1 つ手前へ飛ぶ（Task 8 Minor）。
    const from = index >= 0 ? index : step > 0 ? -1 : 0;
    const target = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled[enabled.length - 1] : step ? enabled[(from + step + enabled.length) % enabled.length] : undefined;
    if (!target) return;
    event.preventDefault(); event.stopPropagation();
    if (!target.onInvoke && target.value !== value) onChange(target.value);
    root.current?.querySelector<HTMLButtonElement>(`button[data-value="${target.value}"]`)?.focus();
  };
  const tab = role === 'tablist', radio = role === 'radiogroup';
  /**
   * 縦向き（追加の編集配置の工具欄）はマウスで押してもフォーカスを持たない。Chromium は押したボタンにフォーカスを残すので、
   * そのままだと次の ↑ ↓（つなぎ目への移動）・Home / End をこの欄の矢印移動が先に取り、工具が黙って変わる。
   * 押す前に欄の中にフォーカスがあれば外す。Tab で入った後の矢印移動はそのまま。
   */
  const keepFocusOff = orientation === 'vertical' ? (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && root.current?.contains(focused)) focused.blur();
  } : undefined;
  // roving tabindex は複合ウィジェット（tablist / radiogroup）専用。group はナビ用の素のボタン列なので
  // 各ボタンを通常の Tab 停止点にする（既定の 0）。ここを選択中のみ 0 にすると非選択ボタンへ Tab で届かなくなる。
  const roving = tab || radio;
  return <div ref={root} className={`native-seg ${className}`.trim()} role={role} aria-label={label} aria-describedby={describedBy} aria-orientation={orientation === 'vertical' ? 'vertical' : undefined}>
    {items.map(item => {
      const selected = value !== null && item.value === value;
      // value===null（AI 表示中）では選択を偽装しない。roving tabindex の停止点だけ先頭へ置く。
      const stop = roving && !item.onInvoke ? (value === null ? (item.value === enabled[0]?.value ? 0 : -1) : (selected ? 0 : -1)) : 0;
      return <button key={item.slotId ?? item.value} type="button" role={tab ? 'tab' : radio && !item.onInvoke ? 'radio' : undefined} data-value={item.value} data-tool-slot={item.slotId} data-preparing={item.preparing ? '' : undefined} draggable={item.draggable}
        aria-label={item.preparing && item.tip ? preparingName(item.tip) : undefined}
        aria-description={item.menuHint}
        aria-describedby={item.tooltipId}
        aria-selected={tab ? selected : undefined} aria-controls={tab ? item.controls : undefined} aria-checked={radio && !item.onInvoke ? selected : undefined}
        aria-current={role === 'group' && selected ? 'page' : undefined} data-selected={selected} tabIndex={stop}
        // M-5: キー文字はアクセシブル名に混ぜない（「選択V」→「選択」）。キーは aria-keyshortcuts で伝える。
        aria-keyshortcuts={item.shortcut ?? item.key}
        title={item.preparing ? item.tip : item.tip ? undefined : item.title} data-tip={item.tip} data-tip-side={item.tip ? tipSide : undefined} disabled={disabled || item.disabled} onKeyDown={move} onMouseDown={keepFocusOff} onClick={() => { if (item.onInvoke) item.onInvoke(); else if (!selected) onChange(item.value); }}>
        {item.label}{item.key && <kbd className="native-key" aria-hidden="true">{item.key}</kbd>}
        {item.menuHint && <span className="native-tool-group-mark" aria-hidden="true" />}
      </button>;
    })}
  </div>;
}
