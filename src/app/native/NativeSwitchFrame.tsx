import type { ReactNode } from 'react';
import { Icon } from '../Icon';
import { TaskProgress } from '../components/TaskProgress';
import { NativeLeftPanelTabs } from './NativeLeftPanelTabs';
import { NativeProjectList } from './NativeProjectList';
import { NativeEditMonitors } from './NativeEditMonitors';
import { NativeColumnRail } from './NativeColumnRail';
import { LEFT_RAIL_ITEMS } from './nativePanelTabs';
import type { DockTab, LeftTab } from './workspaceCarry';

interface Props {
  projectId: string;
  trackLayout?: boolean; compactMonitors?: boolean; meterShown?: boolean;
  markers?: boolean;
  leftTab: LeftTab; onLeftTab(tab: LeftTab): void;
  leftCollapsed: boolean; onOpenLeft(tab?: LeftTab): void; onCollapseLeft(): void;
  /** 右欄の開閉とタブの切り替えは編集画面の右端の縦タブ（NativeActivityBar）が受け持つ。ここは見出しと中身だけ。 */
  rightTab: DockTab | 'ai'; dockTabs: ReadonlyArray<{ value: DockTab; label: string; count?: number }>;
  /** AI タブの端末の受け口（AiTerminalSlot）。AI タブを開いている時だけ出す。 */
  ai: ReactNode;
}

/**
 * 案件を切り替えた直後、新しい案件の文書が届くまでの編集画面の枠（2026-11-18 計画 project-switch-loading の Task 2）。
 * 利用者の要望「画面はそのまま、プレビュー画面とタイムラインがくるくる読み込み中」に合わせ、編集画面（.native-main）と同じ並び・同じクラスで
 * 左の欄（開いていたタブ）・右の欄（開いていたタブ。AI タブなら端末）を描き、プレビューとタイムラインだけを読み込み中にする。
 * 前の案件の中身はここに一切出さない（中身は文書が届いてから NativeWorkspace が描く）。
 * 編集の操作はここに置かない（送る相手の文書がまだ無い）。案件の一覧は押せない（読み込みの途中で別の案件へ移らない）。欄の開閉・タブの切り替えは中身に触れないので効かせる。
 */
export function NativeSwitchFrame(props: Props) {
  const { projectId, leftTab, rightTab, leftCollapsed } = props;
  const title = rightTab === 'ai' ? { label: 'AI', count: undefined } : props.dockTabs.find(tab => tab.value === rightTab) ?? { label: '調整', count: undefined };
  return <div className="native-main" data-switch-loading="true" aria-busy="true">
    {leftCollapsed && <NativeColumnRail side="left" items={LEFT_RAIL_ITEMS} onExpand={value => props.onOpenLeft(value as LeftTab | undefined)} />}
    <aside className="native-library" aria-label="プロジェクトと素材">
      <div className="native-column-head">
        <button type="button" className="btn-ghost native-column-collapse" aria-expanded={true} aria-label="左パネルを畳む" data-tip="左パネルを畳む" data-tip-side="right" onClick={props.onCollapseLeft}><Icon name="chevron-left" size={14} strokeWidth={2.75} /></button>
        <NativeLeftPanelTabs track={props.trackLayout} markers={props.markers} value={leftTab} onChange={props.onLeftTab} />
      </div>
      {leftTab === 'projects'
        ? <div id="native-panel-projects"><NativeProjectList projectId={projectId} disabled onPick={() => undefined} /></div>
        : <div className="native-switch-loading" id={leftTab === 'materials' ? 'native-panel-materials' : `native-panel-${leftTab}`}><TaskProgress label={leftTab === 'materials' ? '素材を読み込んでいます…' : '読み込んでいます…'} compact /></div>}
    </aside>
    <div className="native-resizer native-resizer-left" />
    <NativeEditMonitors enabled={props.trackLayout} compact={props.compactMonitors} loading>
      <section className="native-preview native-switch-loading" aria-label="プレビュー"><TaskProgress label="案件を読み込んでいます…" /></section>
    </NativeEditMonitors>
    <div className="native-resizer native-resizer-right" />
    <section className="native-right-dock">
      <div className="native-dock-title"><h2>{title.label}</h2>{title.count !== undefined && <span className="native-dock-title-count">{title.count}</span>}</div>
      {rightTab === 'ai'
        ? <div className="native-ai-panel" id="native-panel-ai">{props.ai}</div>
        : <div className="native-switch-loading"><TaskProgress label="読み込み中…" compact /></div>}
    </section>
    <div className="native-resizer native-resizer-bottom" />
    {props.trackLayout && <div className="native-tool-column" aria-hidden="true"/>}
    <div className="native-edit-sequence" data-audio-meter={props.meterShown ? 'true' : undefined}>
      <section className="native-timeline-panel native-switch-loading" aria-label="タイムライン"><TaskProgress label="タイムラインを読み込んでいます…" /></section>
      {props.meterShown && <div className="native-audio-meter" aria-hidden="true"/>}
    </div>
  </div>;
}
