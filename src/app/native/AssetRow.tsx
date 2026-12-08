// src/app/native/AssetRow.tsx
import { useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';
import { NativeContextMenu, type MenuPoint, type NativeContextMenuItem } from './NativeContextMenu';

export interface AssetQuickAction {
  /** 読み上げ・試験で探す名前（例「素材A.png を素材置場に保存」）。 */
  label: string;
  /** ツールチップの短い名前（例「素材置場に保存」）。 */
  tip: string;
  icon: IconName;
  className: string;
  disabled?: boolean;
  /** 上の追加の帯から来た時の強調（「再生位置に置く」）。見えない間でも出す。 */
  highlight?: boolean;
  run(): void;
}

interface Props {
  assetId: string;
  name: string;
  /** 種類のアイコン（サムネが無い時）。 */
  kindIcon: IconName;
  /** サムネの画像（画像の素材だけ）。読み込めたら大きさを 2 行目に出す。 */
  thumbSrc?: string;
  /** 2 行目の「画像」「動画 · 0:42」。画像の大きさはサムネから足す。 */
  meta: string;
  /** 2 行目の後ろに足す札（補正済み・リンク素材 など）。 */
  extra?: ReactNode;
  usageCount: number;
  selected: boolean;
  draggable: boolean;
  onSelect(): void;
  onActivate(): void;
  onDragStart(event: DragEvent<HTMLButtonElement>): void;
  /** 乗せた時・選んだ時だけ右に出すアイコン（素材置場に保存・再生位置に置く）。 */
  quick: readonly AssetQuickAction[];
  /** 「…」と右クリックのメニュー。開く時に作る（今の状態で押せるかを決めるため）。 */
  menu(): readonly NativeContextMenuItem[];
}

/**
 * 素材の 1 行（束 C の O11）: サムネ 44×28（無ければ種類のアイコン）・名前・2 行目・使っている場所の数の札。
 * 乗せた時・選んだ時だけ右にアイコン 24px（quick と「…」）。「…」と右クリックで同じメニュー。
 * アイコンは常に DOM にあり、見えない間は不透明度 0（キーボードで移ると見える）。
 */
export function AssetRow({ assetId, name, kindIcon, thumbSrc, meta, extra, usageCount, selected, draggable, onSelect, onActivate, onDragStart, quick, menu }: Props) {
  const [size, setSize] = useState<[number, number] | null>(null), [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<MenuPoint | null>(null), more = useRef<HTMLButtonElement>(null);
  const showMenu = (point: MenuPoint) => setOpen(point);
  const onMore = (event: MouseEvent<HTMLButtonElement>) => {
    if (open) { setOpen(null); return; }
    const box = event.currentTarget.getBoundingClientRect();
    showMenu({ x: box.right - 4, y: box.bottom + 2 });
  };
  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('input,textarea,select')) return;
    event.preventDefault(); onSelect(); showMenu({ x: event.clientX, y: event.clientY });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      showMenu({ x: box.left + 24, y: box.bottom });
    }
  };
  const fullMeta = size ? `${meta} · ${size[0]}×${size[1]}` : meta;
  return <div data-native-asset-id={assetId} className={`native-asset-row native-asset-line${selected ? ' is-selected' : ''}${open ? ' is-menu-open' : ''}`} onContextMenu={onContextMenu}>
    <button type="button" className="native-asset" draggable={draggable} aria-current={selected ? 'true' : undefined}
      onDragStart={onDragStart} onClick={onSelect} onDoubleClick={onActivate} onKeyDown={onKeyDown}>
      <span className="native-asset-thumb" aria-hidden="true">
        {thumbSrc && !failed
          ? <img src={thumbSrc} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)}
            onLoad={event => { const { naturalWidth: w, naturalHeight: h } = event.currentTarget; if (w && h) setSize([w, h]); }} />
          : <Icon name={kindIcon} size={16} />}
      </span>
      <span className="native-asset-body"><strong>{name}</strong><small className="native-asset-meta">{fullMeta}{extra}</small></span>
    </button>
    {usageCount > 0 && <span className="native-asset-uses" role="img" aria-label={`${usageCount} 箇所で使用中`} data-tooltip={`${usageCount} 箇所で使用中`}>{usageCount}</span>}
    <span className="native-asset-tools">
      {quick.map(action => <button key={action.className} type="button" className={`native-asset-tool ${action.className}`} aria-label={action.label}
        data-tooltip={action.tip} data-native-highlight={action.highlight ? 'on' : undefined} disabled={action.disabled} onClick={action.run}><Icon name={action.icon} size={14} /></button>)}
      <button ref={more} type="button" className="native-asset-tool native-asset-more" aria-label={`${name}のその他の操作`} data-tooltip="その他の操作"
        aria-haspopup="menu" aria-expanded={!!open} onClick={onMore}><Icon name="more" size={14} /></button>
    </span>
    {open && <NativeContextMenu label={`${name}の操作`} point={open} items={menu()} trigger={more.current}
      onDismiss={restore => { setOpen(null); if (restore) more.current?.focus({ preventScroll: true }); }} />}
  </div>;
}
