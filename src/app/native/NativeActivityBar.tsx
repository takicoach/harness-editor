// src/app/native/NativeActivityBar.tsx
import { useRef, type KeyboardEvent } from 'react';
import { Icon } from '../Icon';
import { AI_TOOL_NAMES, AiMark } from './AiMark';
import { useAiToolChoice } from '../panels/aiToolChoice';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import { isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { DOCK_TAB_ICONS, HISTORY_TAB_ENABLED, type RailTarget } from './activityBar';
import type { DockTab } from './workspaceCarry';

export interface ActivityTab { value: DockTab; label: string; controls?: string; count?: number }

interface Props {
  tabs: ReadonlyArray<ActivityTab>;
  /** 開いている行き先。右欄を畳んでいる時は null（どれも選んでいない）。 */
  selected: RailTarget | null;
  onSelect(target: RailTarget): void;
  /** 渡さない時は AI のボタンを出さない。busy の間だけリキッドメタルの縁を描く（動くのはこの縁だけ）。 */
  ai?: { busy: boolean; disabled?: boolean };
  /** 右欄のタブを出さない（サムネの画面は AI だけ）。 */
  aiOnly?: boolean;
  /** 「履歴」（束 D2）。渡した時だけ下に寄せて出す。開いている間は selected が 'history'。 */
  onHistory?(): void;
}

/** 次に頼む AI（AI タブで選んだ物）。束 A が共有のフックにするまでは保存先を直接読む。 */
export function readSelectedAiTool(): AiToolId {
  try {
    const value = localStorage.getItem(AI_TOOL_STORAGE_KEY);
    return isAiToolId(value) ? value : 'claude';
  } catch { return 'claude'; }
}

/**
 * 右端に常に置く 40px の縦タブ（束 C の O7。Orca の右の縦タブの寸法）。上から右欄のタブ・区切り・AI・下に寄せて履歴。
 * 選択は面＋太い線の印（2px の線は使わない）。名前はツールチップ（左に出す）。
 * タブは role=tab（監査と支援技術がこれまでどおり「右パネル」の tablist で探せる）、AI は開閉のボタン。
 */
export function NativeActivityBar({ tabs, selected, onSelect, ai, aiOnly = false, onHistory }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const shown = aiOnly ? [] : tabs;
  const focusable = shown.some(tab => tab.value === selected) ? selected : shown[0]?.value;
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]:not(:disabled)') ?? [])];
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowDown' ? (at + 1) % buttons.length : (at - 1 + buttons.length) % buttons.length;
    buttons[next]!.focus();
  };
  const tool = useAiToolChoice();
  return <nav className="native-activity-bar" aria-label="右の縦タブ">
    {shown.length > 0 && <div ref={list} className="native-activity-tabs native-dock-tabs" role="tablist" aria-label="右パネル" aria-orientation="vertical" onKeyDown={move}>
      {shown.map(tab => {
        const active = selected === tab.value;
        return <button key={tab.value} type="button" role="tab" className="native-activity-item" aria-label={tab.label} aria-selected={active}
          aria-controls={tab.controls} tabIndex={tab.value === focusable ? 0 : -1}
          aria-description={tab.count !== undefined ? `${tab.count} 件` : undefined}
          data-tooltip={tab.count !== undefined ? `${tab.label} ${tab.count} 件` : tab.label} data-tooltip-side="left"
          onClick={() => onSelect(tab.value)}>
          <Icon name={DOCK_TAB_ICONS[tab.value]} size={16} />
          {tab.count !== undefined && tab.count > 0 && <span className="native-activity-count" aria-hidden="true">{tab.count > 99 ? '99+' : tab.count}</span>}
        </button>;
      })}
    </div>}
    {ai && <>
      {shown.length > 0 && <div className="native-activity-sep" role="separator" />}
      {/* 「AI に頼む」（2026-12-02 持ち主の決定）: ホームの「AI に頼む」と同じ作り。いつも流れる 4px の金属の縁（steelRims.ts が canvas に描く）と暗い板。
          中は上から「AI」・各社の丸・縦書きの社名。作業中は丸だけゆっくり明滅し、説明とツールチップに「作業中」。 */}
      <button type="button" className="native-activity-item native-activity-ai" data-tutorial="ai-panel" aria-label="AI に頼む"
        aria-description={ai.busy ? `${AI_TOOL_NAMES[tool]}・作業中` : AI_TOOL_NAMES[tool]}
        aria-expanded={selected === 'ai'} data-working={ai.busy ? 'true' : undefined} data-steel-ai=""
        data-tooltip={ai.busy ? `AI に頼む（${AI_TOOL_NAMES[tool]}・作業中）` : `AI に頼む（${AI_TOOL_NAMES[tool]}）`} data-tooltip-side="left" disabled={ai.disabled}
        onClick={() => onSelect('ai')}>
        <canvas data-steel-ai-rim aria-hidden="true" width={1} height={1} />
        <strong className="native-activity-ai-label" aria-hidden="true">AI</strong>
        <AiMark tool={tool} size={8} />
        <span className="native-activity-ai-name" aria-hidden="true">{AI_TOOL_NAMES[tool]}</span>
      </button>
    </>}
    {HISTORY_TAB_ENABLED && onHistory && <button type="button" className="native-activity-item native-activity-history" aria-label="履歴"
      aria-expanded={selected === 'history'} data-tooltip="履歴" data-tooltip-side="left" onClick={onHistory}><Icon name="history" size={16} /></button>}
  </nav>;
}
