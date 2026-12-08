import {Icon} from '../Icon';
import {useCallback,useEffect,useId,useImperativeHandle,useRef,useState,type KeyboardEvent,type RefObject} from 'react';
import {SHAPE_TOOLS} from './NativeShapeToolbar';
import type {ShapeKind} from '../../core/types';
import type {MaterialListTab} from './materialTab';
import {isEscape} from './keyboard';
import {NativeContextMenu, type MenuPoint} from './NativeContextMenu';
import {isTimelineToolZoomScroll} from './useNativeTimelineViewport';

export interface NativeAddBarProps {
  disabled: boolean;
  vertical?: boolean;
  inTimeline?: boolean;
  timelineMenu?: RefObject<TimelineAddMenuHandle | null>;
  ariaShortcut?: string;
  onAddText(): void;
  onAddTitle(): void;
  onPickShape(kind: ShapeKind): void;
  onGoMaterials(tab: Exclude<MaterialListTab, 'video'>): void;
}
export interface TimelineAddMenuHandle { open(): boolean }

const MATERIAL_BUTTONS = [['image', '＋ 画像'], ['bgm', '＋ BGM'], ['se', '＋ 効果音']] as const;

/**
 * 内容を足す操作をまとめる。トラック配置はタイムライン見出しのメニューを使う。
 * 素材の項目は該当タブを開き、「再生位置に置く」を強調する。
 */
export function NativeAddBar(props: NativeAddBarProps) {
  return props.inTimeline ? <TimelineAdd {...props}/> : <LegacyAddBar {...props}/>;
}

function TimelineAdd({disabled, timelineMenu, ariaShortcut, onAddText, onAddTitle, onPickShape, onGoMaterials}: NativeAddBarProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{point:MenuPoint; shapes:boolean}>();
  const id = useId();
  const ignoreScroll = useCallback((event:Event) => isTimelineToolZoomScroll(event) &&
    !!trigger.current?.closest('.native-timeline-panel')?.contains(event.target as Node), []);
  useEffect(() => { if (disabled) setMenu(undefined); }, [disabled]);
  const open = (shapes = false) => {
    const rect = trigger.current!.getBoundingClientRect();
    setMenu({point:{x:rect.left,y:rect.bottom+4},shapes});
  };
  useImperativeHandle(timelineMenu, () => ({
    open() {
      if (disabled || !trigger.current) return false;
      if (!menu) open();
      return true;
    },
  }));
  return <div className="native-add-bar" role="toolbar" aria-label="追加">
    <button ref={trigger} type="button" className="btn-tonal" data-native-script-flush data-tutorial="add-telop"
      aria-haspopup="menu" aria-expanded={!!menu} aria-controls={menu ? id : undefined} aria-keyshortcuts={ariaShortcut}
      disabled={disabled} onClick={() => menu ? setMenu(undefined) : open()}>
      <Icon name="plus"/>追加
    </button>
    {menu && <NativeContextMenu id={id} label={menu.shapes ? '図形の種類' : '追加'} trigger={trigger.current}
      point={menu.point} ignoreScroll={ignoreScroll} compact flat onDismiss={restore => {
        setMenu(undefined);
        if (restore) trigger.current?.focus({preventScroll:true});
      }} items={menu.shapes ? SHAPE_TOOLS.map(shape => ({label:shape.label,run:()=>onPickShape(shape.kind)})) : [
        {label:'テロップ',run:onAddText},
        {label:'タイトル',run:onAddTitle},
        {label:'図形',run:()=>open(true)},
        ...MATERIAL_BUTTONS.map(([tab,label]) => ({label:label.replace(/^＋ /, ''),run:()=>onGoMaterials(tab)})),
      ]}/>}
  </div>;
}

function LegacyAddBar({vertical=false,disabled, onAddText, onAddTitle, onPickShape, onGoMaterials}: NativeAddBarProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId(), host = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { if (open) host.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent): void {
      const root = host.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (isEscape(event.nativeEvent)) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); return; }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault(); event.stopPropagation();
    const items = [...(host.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])];
    const index = items.indexOf(window.document.activeElement as HTMLButtonElement);
    items[(index + step + items.length) % items.length]?.focus();
  };
  return <div className={`native-add-bar${vertical?' is-vertical':''}`} role="toolbar" aria-label="追加" aria-orientation={vertical?'vertical':'horizontal'}>
    <button type="button" className="btn-tonal" data-native-script-flush data-tutorial="add-telop" aria-label="T テキスト" title="テロップ" disabled={disabled} onClick={onAddText}><Icon name="type"/><span className="native-add-label">＋ テロップ</span></button>
    <button type="button" className="btn-tonal" data-native-script-flush aria-label="タイトル" title="タイトル" disabled={disabled} onClick={onAddTitle}><Icon name="captions"/><span className="native-add-label">＋ タイトル</span></button>
    <div className="native-add-menu" ref={host} onKeyDown={keys}>
      <button ref={trigger} type="button" className="btn-tonal" data-native-script-flush aria-label="図形" title="図形（プレビュー上で描く）"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled} onClick={() => setOpen(value => !value)}><Icon name="shapes"/><span className="native-add-label">＋ 図形</span></button>
      {open && <div className="native-add-menu-list" id={menuId} role="menu" aria-label="図形の種類">
        {SHAPE_TOOLS.map(tool => <button key={tool.kind} type="button" role="menuitem" className="native-add-menu-item"
          onClick={() => { setOpen(false); onPickShape(tool.kind); trigger.current?.focus(); }}>{tool.label}</button>)}
      </div>}
    </div>
    {MATERIAL_BUTTONS.map(([value, label]) => <button key={value} type="button" className="btn-tonal" aria-label={label} disabled={disabled}
      onClick={() => onGoMaterials(value)}><Icon name={value==='image'?'image':value==='bgm'?'music':'volume'}/><span className="native-add-label">{label}</span></button>)}
  </div>;
}
