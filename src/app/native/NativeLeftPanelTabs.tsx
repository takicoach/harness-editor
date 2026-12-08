import { Icon } from '../Icon';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NativeContextMenu, type MenuPoint } from './NativeContextMenu';
import { NativeSegmented } from './NativeSegmented';
import { LEFT_TABS, TRACK_LEFT_TABS } from './nativePanelTabs';
import type { LeftTab } from './workspaceCarry';

interface Props {
  track?: boolean;
  markers?: boolean;
  value: LeftTab;
  onChange(tab: LeftTab): void;
  order?: readonly LeftTab[];
  onReorder?(order: readonly LeftTab[]): void;
}

const TAB_DRAG_TYPE='application/x-harness-left-panel-tab';
const tabButton=(target:EventTarget)=>target instanceof Element?target.closest<HTMLButtonElement>('button[role=tab][data-value]'):null;

function revealTab(view: HTMLDivElement, active = view.querySelector('button[aria-selected=true]')) {
  if (!active) return;
  const bounds = view.getBoundingClientRect();
  const tab = active.getBoundingClientRect();
  if (tab.left < bounds.left) view.scrollLeft += tab.left - bounds.left;
  else if (tab.right > bounds.right) view.scrollLeft += tab.right - bounds.right;
}

function clipPartialTabs(view: HTMLDivElement) {
  const bounds = view.getBoundingClientRect();
  let left = 0, right = 0;
  for (const button of view.querySelectorAll('button')) {
    const tab = button.getBoundingClientRect();
    if (tab.left < bounds.left - 1 && tab.right > bounds.left) left = tab.right - bounds.left;
    if (tab.right > bounds.right + 1 && tab.left < bounds.right) right = bounds.right - tab.left;
  }
  view.style.clipPath = left || right ? `inset(0 ${right}px 0 ${left}px)` : '';
}

function TrackTabs({ value, onChange, order, onReorder, markers = true }: Props) {
  const shell = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [menu, setMenu] = useState<MenuPoint | null>(null);
  const dragging=useRef<LeftTab|null>(null), focusAfterMove=useRef<LeftTab|null>(null),reorderable=!!onReorder&&markers;
  const tabs=useMemo(()=>{
    const arranged=(order?.map(id=>TRACK_LEFT_TABS.find(tab=>tab.value===id)!)??TRACK_LEFT_TABS).filter(tab=>markers||tab.value!=='markers');
    return reorderable?arranged.map(tab=>({...tab,draggable:true,shortcut:'Alt+ArrowLeft Alt+ArrowRight',
      title:'Option（Alt）＋←／→ でタブを移動'})):arranged;
  },[order,reorderable,markers]);

  useLayoutEffect(() => {
    const host = shell.current!;
    const view = viewport.current!;
    const row = view.firstElementChild!;
    const measure = () => {
      const needsMenu = row.scrollWidth > host.clientWidth;
      setOverflow(needsMenu);
      if (!needsMenu) setMenu(null);
      revealTab(view);
      clipPartialTabs(view);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(host);
    observer?.observe(row);
    return () => observer?.disconnect();
  }, []);

  useLayoutEffect(() => {
    const view = viewport.current!;
    const moved = focusAfterMove.current;
    focusAfterMove.current = null;
    const focus = moved && [...view.querySelectorAll<HTMLButtonElement>('button[role=tab]')]
      .find(button => button.dataset.value === moved);
    if (focus) focus.focus({preventScroll:true});
    revealTab(view, focus || undefined);
    clipPartialTabs(view);
  }, [value, overflow, order]);

  return <div className="native-left-panel-tabs" ref={shell}>
    <div className="native-left-panel-tabs-viewport" ref={viewport} onScroll={event => clipPartialTabs(event.currentTarget)}
      onKeyDownCapture={onReorder?event=>{
        if(!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.nativeEvent.isComposing||
          (event.key!=='ArrowLeft'&&event.key!=='ArrowRight'))return;
        const button=tabButton(event.target);
        if(!button)return;
        const from=tabs.findIndex(tab=>tab.value===button.dataset.value);
        if(from<0)return;
        event.preventDefault();event.stopPropagation();
        const to=from+(event.key==='ArrowLeft'?-1:1);
        if(to<0||to>=tabs.length)return;
        const next=tabs.map(tab=>tab.value);
        const [moving]=next.splice(from,1);
        next.splice(to,0,moving!);
        focusAfterMove.current=moving!;
        onReorder(next);
      }:undefined}
      onDragStart={reorderable?event=>{
        const id=tabs.find(tab=>tab.value===tabButton(event.target)?.dataset.value)?.value;
        if(!id)return;
        dragging.current=id;
        event.dataTransfer.effectAllowed='move';
        event.dataTransfer.setData(TAB_DRAG_TYPE,id);
      }:undefined}
      onDragOver={reorderable?event=>{
        const target=tabButton(event.target);
        if(!dragging.current||!target||target.dataset.value===dragging.current)return;
        event.preventDefault();event.dataTransfer.dropEffect='move';
      }:undefined}
      onDragEnd={reorderable?()=>{dragging.current=null;}:undefined}
      onDrop={onReorder?event=>{
        const moving=dragging.current,target=tabButton(event.target);
        const targetId=tabs.find(tab=>tab.value===target?.dataset.value)?.value;
        dragging.current=null;
        if(!moving||!target||!targetId||moving===targetId||event.dataTransfer.getData(TAB_DRAG_TYPE)!==moving)return;
        event.preventDefault();
        const bounds=target.getBoundingClientRect();
        const next=tabs.map(tab=>tab.value).filter(id=>id!==moving);
        next.splice(next.indexOf(targetId)+(event.clientX>=bounds.left+bounds.width/2?1:0),0,moving);
        onReorder(next);
      }:undefined}>
      <NativeSegmented className="native-library-tabs native-seg-grow" role="tablist" label="左パネル"
        items={tabs} value={value} onChange={onChange} />
    </div>
    {overflow && <button ref={more} type="button" className="btn-ghost native-left-panel-tabs-more"
      aria-label="パネルを選ぶ" data-tooltip="パネルを選ぶ" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
        const button = event.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { x: button.left, y: button.bottom + 3 });
      }}><Icon name="more" /></button>}
    {overflow && menu && <NativeContextMenu label="左パネルを選ぶ" point={menu} trigger={more.current}
      items={tabs.map(tab => ({
        label: tab.label, radio: true, checked: value === tab.value, run: () => onChange(tab.value),
      }))}
      onDismiss={restore => {
        setMenu(null);
        if (restore) more.current?.focus({ preventScroll: true });
      }} />}
  </div>;
}

export function NativeLeftPanelTabs(props: Props) {
  if (props.track) return <TrackTabs {...props} />;
  return <NativeSegmented className="native-library-tabs native-seg-grow" role="tablist" label="左パネル"
    items={LEFT_TABS} value={props.value} onChange={props.onChange} />;
}
