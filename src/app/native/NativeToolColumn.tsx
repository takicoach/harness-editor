import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NativeContextMenu, contextMenuPosition } from './NativeContextMenu';
import { Icon } from '../Icon';
import { toolSlots, type EditButtonSetting } from '../layout/editButtonLayout';
import { NativeSegmented, type SegmentItem } from './NativeSegmented';
import { SHAPE_TOOLS } from './NativeShapeToolbar';
import { isEscape } from './keyboard';
import type { ShapeKind } from '../../core/types';
import type { NativeTool } from './NativeTimeline';

const SHAPE_IDS: Record<ShapeKind, string> = {rect:'shape', ellipse:'ellipse', arrow:'shape-arrow', line:'shape-line', triangle:'shape-triangle', angle:'shape-angle'};
const MENU_HINT = '長押し、右クリック、または Shift+F10';
type Tool = SegmentItem<string>;
type Anchor = { button: HTMLButtonElement; slotId: string };

function ToolHint({ id, anchor, face, members }: {
  id: string; anchor: HTMLElement; face: Tool; members: readonly Tool[];
}) {
  const tip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = tip.current!;
    const box = anchor.getBoundingClientRect(), size = element.getBoundingClientRect();
    const viewport = {width:window.innerWidth, height:window.innerHeight};
    const x = box.right + 8 + size.width + 8 <= viewport.width ? box.right + 8 : box.left - 8 - size.width;
    const y = Math.max(8, Math.min(viewport.height - size.height - 8, box.top + (box.height - size.height) / 2));
    const {left, top} = contextMenuPosition({x, y}, size, viewport);
    element.style.left = left + 'px';
    element.style.top = top + 'px';
  }, [anchor, face, members]);
  return createPortal(<div ref={tip} className="native-tool-hint" role="tooltip" id={id}>
    <span><strong>{face.name ?? face.tip ?? face.value}</strong>{' '}
      {(face.menuShortcut?.shortcut ?? face.key ?? face.shortcut) && <kbd>{face.menuShortcut?.shortcut ?? face.key ?? face.shortcut}</kbd>}</span>
    {members.length > 1 && <small>長押しで{' '}
      {members.filter(item => item.value !== face.value).map(item => item.name ?? item.tip ?? item.value).join(' ／ ')}</small>}
  </div>, document.body);
}

export function NativeToolColumn({ items, buttons, value, history, onChange, onText, onTitle, onShape, addDisabled = false }: {
  items: ReadonlyArray<SegmentItem<NativeTool>>;
  buttons?: readonly EditButtonSetting[];
  value: NativeTool;
  history?: Record<string, string>;
  onChange(value: NativeTool): void;
  onText?(): void;
  onTitle?(): void;
  addDisabled?: boolean;
  onShape?(kind: ShapeKind): void;
}) {
  const action = (id: string, name: string, icon: ReactNode, onInvoke: () => void): Tool => ({
    value:id, name, tip:name, label:<>{icon}<span className="native-sr-only">{name}</span></>, disabled:addDisabled, onInvoke,
  });
  const actions = [
    ...(onText ? [action('text','テロップ',<Icon name="type"/>,onText)] : []),
    ...(onTitle ? [action('title','タイトル',<Icon name="title-tool"/>,onTitle)] : []),
    ...(!onShape ? [] : SHAPE_TOOLS.map(shape => action(SHAPE_IDS[shape.kind], shape.label,
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d={shape.d}/></svg>,
      () => onShape(shape.kind)))),
  ];
  const tools = new Map<string, Tool>([...items, ...actions].map(item => [item.value, item]));
  const slots = toolSlots(buttons ?? Array.from(tools.keys(), id => ({id,visible:true}))).flatMap(({slot, members}) => {
    const visible = members.flatMap(setting => {
      const tool = tools.get(setting.id);
      return setting.visible && tool ? [tool] : [];
    });
    return visible.length ? [{id:slot.id, members:visible}] : [];
  });
  const [remembered, remember] = useState<Record<string, string>>(() => ({...history}));
  const rememberChoice = useCallback((slotId: string, choice: string) => {
    if (history) history[slotId] = choice;
    remember(previous => previous[slotId] === choice ? previous : {...previous,[slotId]:choice});
  }, [history]);
  const currentSlot = slots.find(slot => slot.members.some(item => item.value === value))?.id;
  useEffect(() => {
    if (currentSlot) rememberChoice(currentSlot, value);
  }, [currentSlot, value, rememberChoice]);
  const [menu, setMenu] = useState<(Anchor & {point:{x:number;y:number}; keyboard:boolean})>();
  const [hint, setHint] = useState<Anchor>();
  const tooltipId = useId();
  const timer = useRef<number>();
  const hover = useRef<number>();
  const origin = useRef<{x:number;y:number}>();
  const suppressed = useRef<HTMLButtonElement>();
  const cancelPress = () => { window.clearTimeout(timer.current); timer.current=undefined; origin.current=undefined; };
  const hide = useCallback(() => { window.clearTimeout(hover.current); setHint(undefined); }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (isEscape(event)) hide(); };
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(hover.current);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('keydown', escape, true);
    };
  }, [hide]);
  const anchorFor = (target: EventTarget | null): Anchor | undefined => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>('button[data-tool-slot]') : null;
    return button?.dataset.toolSlot && !button.disabled ? {button, slotId:button.dataset.toolSlot} : undefined;
  };
  const hasRelated = (anchor: Anchor | undefined): anchor is Anchor =>
    !!anchor && (slots.find(slot => slot.id === anchor.slotId)?.members.length ?? 0) > 1;
  const reveal = (anchor: Anchor, keyboard = false) => {
    hide();
    const box = anchor.button.getBoundingClientRect();
    setMenu({...anchor,point:{x:box.right+5,y:box.top},keyboard});
  };
  const select = (slotId: string, item: Tool) => {
    rememberChoice(slotId, item.value);
    if (item.onInvoke) item.onInvoke();
    else {
      const tool = items.find(candidate => candidate.value === item.value);
      if (tool) onChange(tool.value);
    }
  };
  const faces = slots.map(slot => {
    const face = slot.members.find(item => item.value === value)
      ?? slot.members.find(item => item.value === remembered[slot.id]) ?? slot.members[0]!;
    return {...face,slotId:slot.id, tip:undefined, tooltipId:hint?.slotId===slot.id ? tooltipId : undefined,
      menuHint:slot.members.length > 1 ? MENU_HINT + 'で関連する工具を表示' : undefined,
      onInvoke:face.onInvoke ? () => select(slot.id,face) : undefined};
  });
  const alternatives = slots.find(slot => slot.id === menu?.slotId)?.members;
  const hintSlot = slots.find(slot => slot.id === hint?.slotId);
  const hintFace = faces.find(face => face.slotId === hint?.slotId);
  return <div className="native-tool-column"
    onPointerOver={event=>{
      const anchor=anchorFor(event.target);
      if (!anchor || menu || (event.relatedTarget instanceof Node && anchor.button.contains(event.relatedTarget))) return;
      hide(); hover.current=window.setTimeout(()=>setHint(anchor),400);
    }}
    onPointerOut={event=>{
      const anchor=anchorFor(event.target);
      if (anchor && !(event.relatedTarget instanceof Node && anchor.button.contains(event.relatedTarget))) hide();
    }}
    onFocus={event=>{const anchor=anchorFor(event.target);if(anchor&&!menu){hide();setHint(anchor);}}}
    onBlur={hide}
    onPointerDownCapture={event=>{
      cancelPress();hide();suppressed.current=undefined;
      const anchor=event.button===0?anchorFor(event.target):undefined;
      if(!hasRelated(anchor))return;
      origin.current={x:event.clientX,y:event.clientY};
      timer.current=window.setTimeout(()=>{suppressed.current=anchor.button;reveal(anchor);},450);
    }}
    onPointerMoveCapture={event=>{const began=origin.current;if(began&&Math.hypot(event.clientX-began.x,event.clientY-began.y)>8)cancelPress();}}
    onPointerUpCapture={cancelPress} onPointerCancelCapture={cancelPress}
    onPointerLeave={()=>{cancelPress();hide();}}
    onClickCapture={event=>{
      if(event.target instanceof Node&&suppressed.current?.contains(event.target)){
        suppressed.current=undefined;event.stopPropagation();event.preventDefault();
      }
    }}
    onContextMenu={event=>{const anchor=anchorFor(event.target);if(hasRelated(anchor)){event.preventDefault();event.stopPropagation();cancelPress();reveal(anchor);}}}
    onKeyDownCapture={event=>{
      if(event.key!=='ContextMenu'&&!(event.key==='F10'&&event.shiftKey))return;
      const anchor=anchorFor(event.target);
      if(hasRelated(anchor)){event.preventDefault();event.stopPropagation();reveal(anchor,true);}
    }}>
    {faces.length>0&&<NativeSegmented orientation="vertical" className="native-tools native-tools-vertical" label="工具"
      items={faces} value={faces.some(face=>face.value===value)?value:null} onChange={key=>{
        const tool=items.find(item=>item.value===key);if(tool)onChange(tool.value);
      }}/>}
    {hint&&hintSlot&&hintFace&&!menu&&<ToolHint id={tooltipId} anchor={hint.button}
      face={tools.get(hintFace.value)!} members={hintSlot.members}/>}
    {menu&&alternatives&&<NativeContextMenu label="関連する道具" point={menu.point} trigger={menu.button}
      scrollAnchor={menu.button.parentElement ?? undefined} compact flat
      onDismiss={restore=>{setMenu(undefined);if(restore&&menu.keyboard)menu.button.focus({preventScroll:true});}}
      items={alternatives.map(item=>({label:item.name??item.tip??item.value,...item.menuShortcut,disabled:item.disabled,
        radio:!item.onInvoke, checked:item.onInvoke?undefined:item.value===value, run:()=>select(menu.slotId,item)}))}/>}
  </div>;
}
