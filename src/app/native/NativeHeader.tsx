// src/app/native/NativeHeader.tsx
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { TaskProgress } from '../components/TaskProgress';
import { NativeSegmented } from './NativeSegmented';
import { NativeAutoSaveToggle } from './NativeAutoSaveToggle';
import { NativeMenuButton, themeMenuItems, type NativeMenuItem } from './NativeMenuButton';
import type { ThemePreference } from '../../core/theme';
import { headerCompact } from './headerLayout';
import {NativeSaveProgress} from './NativeSaveProgress';

export type NativeMode = 'review' | 'edit' | 'finish' | 'thumbnail';
export type NativeSaveState = 'saved' | 'dirty' | 'busy' | 'none';
export interface NativeHeaderProps {
  title: string; saveState: NativeSaveState;
  mode: NativeMode; onMode(mode: NativeMode): void;
  canUndo: boolean; canRedo: boolean; busy: boolean; onUndo(): void; onRedo(): void;
  onHome(): void; onActivity(): void;
  onSettings(): void; /** 設定が開いているか（今は表示に使わない。呼ぶ側の互換のため残す）。 */ settingsOpen: boolean;
  onNotifications?(): void; notificationsOpen?: boolean; unreadNotifications?: number;
  /** 「？」使い方（ヘルプ）。渡したときだけ「…」メニューに出す（F2）。 */
  onHelp?(): void;
  /** キーボードショートカットの一覧。shortcutsKey はその右端に出すキー（キー設定の「ショートカット一覧」の 1 つ目）。 */
  onShortcuts?(): void; shortcutsKey?: readonly string[];
  /** 検索窓を開く。paletteKey は開くキー（⌘K・⌘P の空いている方。両方とも割り当てられていれば無し）。 */
  onPalette?(): void; paletteKey?: readonly string[];
  /** はじめの案内（チュートリアル）をもう一度。 */
  onTutorial?(): void;
  /** 作業画面の管理（ダイアログ）。workspacePresets は「作業画面 ›」の子の一覧に出す保存済みの配置（開くたびに読む）。 */
  onWorkspaces?(): void; workspacePresets?(): Array<{ label: string; run(): void }>;
  /** 新しい版を確かめる（下端の帯に今すぐ読み直させる）。 */
  onCheckUpdate?(): void;
  autoSave: boolean; onAutoSave(value: boolean): void;
  onSave(): void; saveDisabled: boolean; saveProgress?:number|null;
  exportControl: ReactNode;
  /** 「AI に頼む」（F3）。上の帯の右、書き出しの左に固定する。 */
  aiControl?: ReactNode;
  /** テーマ（F3）。渡したときだけ「…」メニューに 3 択を出す。 */
  themePreference?: ThemePreference; onTheme?(preference: ThemePreference): void;
  /** 「サムネ」を押せない理由（動画の編集データが未読込など）。渡したときはボタンを無効にしてツールチップに出す。 */
  thumbnailUnavailable?: string | null;
  /** プロモード（2026-11-29 段 4）。切の時は「編集」を出さない。既定は入（単体の部品として使う時に今の並びのまま）。 */
  pro?: boolean;
  /** 次に「元に戻す」で戻る操作の名前（履歴の名前）。あればツールチップに添える。 */
  undoLabel?: string;
  /** 元に戻すにポインターを載せた・焦点を当てた時。履歴（名前）を読んでいなければ読む。 */
  onUndoHint?(): void;
}
/**
 * 「…」の項目（束 A O3。Orca の HelpMenuItems の並び）: キーボードショートカット・使い方・はじめの案内 ｜ 設定・作業画面 › ｜ テーマ ｜ 新しい版を確かめる。
 * 渡されていない項目は出さない（区切りは次に出る項目へ付け直す）。
 */
export function editorMenuItems(p: Pick<NativeHeaderProps, 'onShortcuts' | 'shortcutsKey' | 'onPalette' | 'paletteKey' | 'onHelp' | 'onTutorial' | 'onSettings' | 'onWorkspaces' | 'workspacePresets' | 'themePreference' | 'onTheme' | 'onCheckUpdate'>): NativeMenuItem[] {
  const groups: NativeMenuItem[][] = [
    [
      ...(p.onShortcuts ? [{ label: 'キーボードショートカット', icon: 'keyboard' as const, shortcut: p.shortcutsKey, run: p.onShortcuts }] : []),
      ...(p.onPalette ? [{ label: '検索窓を開く', icon: 'search' as const, shortcut: p.paletteKey, run: p.onPalette }] : []),
      ...(p.onHelp ? [{ label: '使い方（ヘルプ）', icon: 'book' as const, run: p.onHelp }] : []),
      ...(p.onTutorial ? [{ label: 'はじめの案内', icon: 'help' as const, run: p.onTutorial }] : []),
    ],
    [
      { label: '設定', icon: 'settings', shortcut: ['⌘', ','], run: p.onSettings },
      ...(p.onWorkspaces ? [{ label: '作業画面', icon: 'adjust' as const, submenu: () => {
        const presets = p.workspacePresets?.() ?? [];
        return [...presets, { label: '作業画面を管理…', run: p.onWorkspaces!, separatorBefore: presets.length > 0 }];
      } }] : []),
    ],
    p.themePreference && p.onTheme ? themeMenuItems(p.themePreference, p.onTheme) : [],
    p.onCheckUpdate ? [{ label: '新しい版を確かめる', icon: 'download', run: p.onCheckUpdate }] : [],
  ];
  return groups.filter(group => group.length).flatMap((group, index) => group.map((item, at) => at === 0 ? { ...item, separatorBefore: index > 0 } : item));
}
const MODES = [{ value: 'review', label: '確認' }, { value: 'edit', label: '編集' }, { value: 'finish', label: '仕上げ' }, { value: 'thumbnail', label: 'サムネ' }] as const;
const SAVE_LABEL: Record<NativeSaveState, string> = { saved: '保存済み', dirty: '未保存の変更', busy: '', none: '' };

/**
 * トップバー（添削 F2・F3、2026-11-30）: 左＝場所（ホーム・題名・保存の状態と自動保存）、中央＝モード、
 * 右＝押す頻度の順に 3 群（① 元に戻す・やり直す ② AI の作業・通知・「…」 ③ AI に頼む・書き出し）。
 * ？・作業画面・設定・テーマは「…」の中。保存は状態の文字のボタン（押すと今すぐ保存）。
 */
export function NativeHeader({ title, saveState, mode, onMode, canUndo, canRedo, busy, onUndo, onRedo, onHome, onActivity, onSettings, onNotifications, notificationsOpen, unreadNotifications=0, onHelp, onShortcuts, shortcutsKey, onPalette, paletteKey, onTutorial, onWorkspaces, workspacePresets, onCheckUpdate, autoSave, onAutoSave, onSave, saveDisabled, saveProgress=null, exportControl, aiControl, themePreference, onTheme, thumbnailUnavailable=null, pro = true, undoLabel, onUndoHint }: NativeHeaderProps) {
  const element = useRef<HTMLElement>(null);
  const saveStateId = useId();
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const host = element.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => setCompact(headerCompact(entries[0]?.contentRect.width ?? host.clientWidth)));
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const menu = editorMenuItems({ onShortcuts, shortcutsKey, onPalette, paletteKey, onHelp, onTutorial, onSettings, onWorkspaces, workspacePresets, themePreference, onTheme, onCheckUpdate });
  return <header ref={element} className="native-header" data-compact={compact ? 'true' : undefined}>
    <div className="native-header-left">
      <button className="btn-ghost native-header-icon" data-native-script-flush aria-label="ホームに戻る" onClick={onHome}><Icon name="home" /></button>
      <span className="native-brand">Harness <span>Editor</span></span>
      <strong className="native-project-title" title={title}>{title}</strong>
      <div className="native-save-cluster">
        {saveProgress!==null?<NativeSaveProgress percent={saveProgress}/>:<button type="button" className="native-save-status" data-tutorial="save" data-native-script-flush aria-label="保存" aria-describedby={saveStateId}
          title={saveState === 'dirty' ? '未保存の変更があります。押すと今すぐ保存（⌘S）' : '押すと今すぐ保存（⌘S）'} disabled={saveDisabled} onClick={onSave}>
          <span id={saveStateId} className={`native-save-state native-save-${saveState}`}>{saveState === 'busy' ? <TaskProgress label="処理中…" compact /> : saveState === 'none' ? '保存' : <><i className="native-save-dot" aria-hidden="true" />{SAVE_LABEL[saveState]}</>}</span>
        </button>}
        <span className="native-auto-save" data-tutorial="save"><NativeAutoSaveToggle checked={autoSave} onChange={onAutoSave} /></span>
      </div>
    </div>
    <nav className="native-header-center" aria-label="ワークスペース" data-tutorial="modes"><NativeSegmented role="group" label="モード" items={(pro ? MODES : MODES.filter(item => item.value !== 'edit')).map(item => thumbnailUnavailable && item.value === 'thumbnail' ? { ...item, disabled: true, title: thumbnailUnavailable } : item)} value={mode} onChange={onMode} /></nav>
    <div className="native-header-actions">
      <div className="native-header-group native-btn-group" data-group="history">
        <button className="btn-ghost native-header-icon" data-native-script-flush title={undoLabel ? `元に戻す: ${undoLabel}（⌘/Ctrl Z）` : '元に戻す（⌘/Ctrl Z）'} aria-label="元に戻す" disabled={!canUndo || busy} onClick={onUndo} onPointerEnter={onUndoHint} onFocus={onUndoHint}><Icon name="undo" /></button>
        <button className="btn-ghost native-header-icon" data-native-script-flush title="やり直す（⇧⌘/Ctrl Z）" aria-label="やり直す" disabled={!canRedo || busy} onClick={onRedo}><Icon name="redo" /></button>
      </div>
      <div className="native-header-group" data-group="status">
        <button className="btn-secondary native-ai-work" data-tutorial="ai-work" aria-label="AIの作業" title="AIの作業" onClick={onActivity}><Icon name="rows" /><span className="native-ai-work-label">AIの作業</span></button>
        {onNotifications && <button className="btn-ghost native-header-icon native-notification-button" aria-label="通知・エラー履歴" aria-expanded={notificationsOpen} title={`通知・エラー履歴${unreadNotifications?`（未読 ${unreadNotifications} 件）`:''}`} onClick={onNotifications}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><circle cx="12" cy="17" r=".7" fill="currentColor"/></svg>
          {unreadNotifications>0&&<span className="native-notification-count">{unreadNotifications>99?'99+':unreadNotifications}</span>}
        </button>}
        <NativeMenuButton className="native-header-more" label="その他" items={menu}
          buttonProps={{ className: 'btn-ghost native-header-icon', 'data-tutorial': onHelp ? 'help' : undefined, 'data-header-more': '', 'data-tooltip': 'その他（使い方・設定・テーマ）' }}><Icon name="more" strokeWidth={3} /></NativeMenuButton>
      </div>
      <div className="native-header-group" data-group="act">
        {aiControl}
        {exportControl}
      </div>
    </div>
  </header>;
}
