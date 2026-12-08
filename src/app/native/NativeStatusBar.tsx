import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { isEscape } from './keyboard';
import './native-status-bar.css';
import { MILESTONES, dismissMilestones, useMilestones } from './milestones';
import { Icon } from '../Icon';
import { AI_TOOL_NAMES, AiMark } from './AiMark';
import { NativeMenuButton, type NativeMenuItem } from './NativeMenuButton';
import { UsageBar, UsageChip, topUsage, usageLevel, usageText, type ToolUsage, type UsageWindow } from './UsageChip';
import { fitStatusItems } from './statusOverflow';
import { UPDATE_CHECK_EVENT } from './statusBarEvents';
import { useAiToolChoice, saveAiToolChoice } from '../panels/aiToolChoice';
import { toolButtonState, type ToolInfo } from '../panels/aiToolSwitcher';
import { AI_TOOL_IDS, isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { AiSetupDialog } from '../setup/AiSetupDialog';

/**
 * 下端の帯（依頼書 .sdd/orca-features の候補 1。Orca の下端の帯を参考にした。束 A O1・O5・O6・O10 で作り直し）。
 * ホームと編集画面の最下段に置く。左＝設定の歯車・次に頼む AI、右＝AI の使用率・空き容量・新しい版・スリープさせない・はじめての手順。
 * 右はアイコン＋最小の数字で、全文はツールチップ。窓が狭い時は右から順に「+N」にまとめ、押すと全部を出す。
 * 状態はサーバーの /api/system/status を、窓が見えている間だけ数秒ごとに読む。
 */
export type KeepAwakeMode = 'on' | 'auto' | 'off';
export interface KeepAwakeStatus { mode: KeepAwakeMode; active: boolean; supported: boolean }
export interface AppUpdateStatus { state: 'none' | 'available' | 'internal' | 'disabled' | 'unknown'; current: string; latest?: string; url?: string }
export type { ToolUsage, UsageWindow };
export interface AiUsageStatus { claude?: ToolUsage; codex?: ToolUsage }
export interface ResourceGroup { kind: string; label: string; count: number; cpuPercent: number; memoryBytes: number }
export interface ResourceSnapshot { supported: boolean; groups: ResourceGroup[]; total: { cpuPercent: number; memoryBytes: number }; disk: { freeBytes: number; totalBytes: number } | null }
export interface SystemStatus {
  keepAwake: KeepAwakeStatus; update?: AppUpdateStatus; usage?: AiUsageStatus; resources?: ResourceSnapshot;
  /** サーバーの答えた版の状態そのまま（「新しい版を確かめる」の結果の言葉に使う。案内は update の方）。 */
  updateCheck?: { state: string; current: string };
}

/** 空きがこれを下回ったら帯の資源の文字を強める（書き出しの一時ファイルが入らなくなる目安）。 */
export const LOW_DISK_BYTES = 10 * 1024 ** 3;

const USAGE_TOOLS = [{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }] as const;

/** 「この版は案内しない」を覚える鍵（値は版の文字列）。 */
export const UPDATE_DISMISSED_KEY = 'harness-update-dismissed-v1';
/** 配布ページの形（GitHub の Releases の中）。どのリポジトリかはサーバー（appUpdate.ts）が決めて確かめる。 */
const RELEASE_PAGE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\//;

export const KEEP_AWAKE_CHOICES: ReadonlyArray<{ mode: KeepAwakeMode; label: string; detail: string }> = [
  { mode: 'auto', label: '作業中だけ', detail: '書き出し・文字起こし・AI の作業中は Mac を眠らせない' },
  { mode: 'on', label: 'ずっと', detail: 'このアプリを開いている間は Mac を眠らせない' },
  { mode: 'off', label: '切', detail: 'Mac の設定どおりに眠る' },
];

const POLL_MS = 5000;

/** サーバーの答えの形を確かめる（古いサーバー・試験の偽の通信が別の形を返しても帯で落ちない）。 */
export function parseSystemStatus(value: unknown): SystemStatus | null {
  const keep = (value as { keepAwake?: Partial<KeepAwakeStatus> } | null)?.keepAwake;
  if (!keep || !KEEP_AWAKE_CHOICES.some(choice => choice.mode === keep.mode) || typeof keep.active !== 'boolean' || typeof keep.supported !== 'boolean') return null;
  const update = (value as { update?: Partial<AppUpdateStatus> }).update;
  const result: SystemStatus = { keepAwake: { mode: keep.mode as KeepAwakeMode, active: keep.active, supported: keep.supported } };
  // 配布ページの外を指す URL は出さない（サーバーでも同じ確かめをしている）。
  if (update?.state === 'available' && typeof update.current === 'string' && typeof update.latest === 'string' && typeof update.url === 'string' && RELEASE_PAGE.test(update.url)) {
    result.update = { state: 'available', current: update.current, latest: update.latest, url: update.url };
  }
  if (typeof update?.state === 'string' && typeof update.current === 'string') result.updateCheck = { state: update.state, current: update.current };
  const usage = parseUsage((value as { usage?: unknown }).usage);
  if (usage) result.usage = usage;
  const resources = parseResources((value as { resources?: unknown }).resources);
  if (resources) result.resources = resources;
  return result;
}

function parseToolUsage(value: unknown): ToolUsage | null {
  const usage = value as { windows?: unknown; updatedAt?: unknown } | null;
  if (!usage || !Array.isArray(usage.windows) || typeof usage.updatedAt !== 'string') return null;
  const windows = usage.windows.filter((w): w is UsageWindow => !!w && typeof w.label === 'string' && typeof w.usedPercent === 'number'
    && Number.isFinite(w.usedPercent) && typeof w.resetsAt === 'string' && !Number.isNaN(Date.parse(w.resetsAt)));
  return windows.length ? { windows, updatedAt: usage.updatedAt } : null;
}

function parseUsage(value: unknown): AiUsageStatus | null {
  if (!value || typeof value !== 'object') return null;
  const result: AiUsageStatus = {};
  for (const tool of USAGE_TOOLS) {
    const usage = parseToolUsage((value as Record<string, unknown>)[tool.id]);
    if (usage) result[tool.id] = usage;
  }
  return Object.keys(result).length ? result : null;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function parseResources(value: unknown): ResourceSnapshot | null {
  const snapshot = value as Partial<ResourceSnapshot> | null;
  if (!snapshot || typeof snapshot.supported !== 'boolean' || !Array.isArray(snapshot.groups) || !snapshot.total || !isNumber(snapshot.total.cpuPercent) || !isNumber(snapshot.total.memoryBytes)) return null;
  const groups = snapshot.groups.filter((g): g is ResourceGroup => !!g && typeof g.kind === 'string' && typeof g.label === 'string' && isNumber(g.count) && isNumber(g.cpuPercent) && isNumber(g.memoryBytes));
  const disk = snapshot.disk && isNumber(snapshot.disk.freeBytes) && isNumber(snapshot.disk.totalBytes) ? { freeBytes: snapshot.disk.freeBytes, totalBytes: snapshot.disk.totalBytes } : null;
  return { supported: snapshot.supported, groups, total: { cpuPercent: snapshot.total.cpuPercent, memoryBytes: snapshot.total.memoryBytes }, disk };
}

/** バイト数を「1.2 GB」「340 MB」にする。 */
export function formatBytes(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** リセットまでの残りを「2時間10分」「3日4時間」の言葉にする。 */
export function untilReset(resetsAt: string, now: Date): string {
  const minutes = Math.max(0, Math.round((Date.parse(resetsAt) - now.getTime()) / 60000));
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  if (days > 0) return `${days}日${hours ? `${hours}時間` : ''}`;
  if (hours > 0) return `${hours}時間${rest ? `${rest}分` : ''}`;
  return `${rest}分`;
}

/** 帯に出す 1 行（いちばん使っている窓）。 */
export function usageSummary(label: string, usage: ToolUsage): string {
  const top = usage.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return `${label} ${top.label} ${Math.round(top.usedPercent)}%`;
}

function readDismissed(): string | null {
  try { return localStorage.getItem(UPDATE_DISMISSED_KEY); } catch { return null; }
}

export function keepAwakeSummary(status: KeepAwakeStatus): string {
  const choice = KEEP_AWAKE_CHOICES.find(item => item.mode === status.mode);
  return `スリープさせない: ${choice?.label ?? status.mode}`;
}

export function useSystemStatus(pollMs = POLL_MS): [SystemStatus | null, (next: SystemStatus) => void, () => Promise<SystemStatus | null>] {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const readRef = useRef<(force: boolean) => Promise<SystemStatus | null>>(async () => null);
  /** 外から状態を書いた回数。読み直しは送った時の回数を覚え、戻るまでに書かれていたら古い応答として捨てる（「新しい版を確かめる」の結果を上書きしない）。 */
  const writesRef = useRef(0);
  useEffect(() => {
    let disposed = false, inflight: Promise<SystemStatus | null> | null = null;
    const read = (force: boolean): Promise<SystemStatus | null> => {
      // 前の問い合わせが戻るまで次を送らない（応答しないサーバーへ問い合わせを積み重ねない）。押した読み直しは戻りを待つ。
      if (inflight) return force ? inflight : Promise.resolve(null);
      if (!force && document.visibilityState === 'hidden') return Promise.resolve(null);
      const writes = writesRef.current;
      inflight = (async () => {
        try {
          const response = await fetch('/api/system/status');
          if (!response.ok) return null;
          const next = parseSystemStatus(await response.json());
          if (next && !disposed && writes === writesRef.current) setStatus(next);
          return next;
        } catch { return null; /* 通信が切れている間は前の表示のまま */ }
        finally { inflight = null; }
      })();
      return inflight;
    };
    readRef.current = read;
    void read(false);
    const timer = window.setInterval(() => void read(false), pollMs);
    const visible = () => { if (document.visibilityState === 'visible') void read(false); };
    document.addEventListener('visibilitychange', visible);
    return () => { disposed = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [pollMs]);
  const refresh = useCallback(() => readRef.current(true), []);
  const write = useCallback((next: SystemStatus) => { writesRef.current += 1; setStatus(next); }, []);
  return [status, write, refresh];
}

/** 帯の右側の 1 項目。帯にも「+N」の面にも同じ中身を出す。 */
interface StatusItem {
  key: string;
  className: string;
  /** 開く面の名前（「+N」の面では見出し）。 */
  label: string;
  /** 起点ボタンの読み上げ名とツールチップ（全文）。 */
  text: string;
  /** ツールチップだけ別の文にする時（「+N」の中身の一覧）。 */
  tooltip?: string;
  trigger: ReactNode;
  /** 選択肢の一覧（menu）か案内の面（dialog）か。 */
  menu: boolean;
  active?: boolean;
  panel: (close: (refocus: boolean) => void) => ReactNode;
}

/**
 * 帯の項目の起点ボタンと、その上に開く小さな面。外側の押下と Esc で閉じ、Esc では起点へ戻る。
 * menu=true は選択肢の一覧（↑↓ で移る・開いたら選ばれている項目へ）、false は案内の面（開いたら data-autofocus の物か面そのものへ）。
 * 起点はアイコン＋最小の数字なので、全文は読み上げ名とツールチップ（data-tooltip）に入れる。
 */
function StatusPopover({ item, openSignal = 0, hidden = false }: { item: StatusItem; openSignal?: number; hidden?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus: boolean) => { setOpen(false); if (refocus) button.current?.focus(); }, []);
  useEffect(() => { if (openSignal > 0 && !hidden) setOpen(true); }, [openSignal, hidden]);
  useEffect(() => { if (hidden) setOpen(false); }, [hidden]);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) close(false); };
    const key = (event: KeyboardEvent) => { if (!isEscape(event)) return; event.preventDefault(); event.stopPropagation(); close(true); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key, true);
    const panel = root.current?.querySelector('.native-status-menu');
    // 選択肢は選ばれている項目へ、案内は data-autofocus の付いた物へ、無ければ面そのものへ（消す・閉じるボタンに最初から焦点を置かない）。
    (panel?.querySelector<HTMLElement>('[aria-checked=true]') ?? panel?.querySelector<HTMLElement>('[data-autofocus]') ?? panel as HTMLElement | null | undefined)?.focus();
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true); };
  }, [open, close]);
  return <div ref={root} className={`native-status-item ${item.className}`} data-status-item={item.key}
    {...(item.active === undefined ? {} : { 'data-active': item.active ? 'true' : 'false' })}
    {...(hidden ? { 'data-overflow': 'true', 'aria-hidden': true, inert: '' } : {})}>
    <button ref={button} type="button" className="native-status-button" aria-haspopup={item.menu ? 'menu' : 'dialog'} aria-expanded={open} aria-controls={open ? id : undefined}
      aria-label={item.text} data-tooltip={item.tooltip ?? item.text} data-tooltip-side="top" tabIndex={hidden ? -1 : undefined} onClick={() => setOpen(value => !value)}>{item.trigger}</button>
    {open && <div id={id} className="native-status-menu" role={item.menu ? 'menu' : 'dialog'} aria-label={item.label} tabIndex={-1} onKeyDown={event => moveInMenu(event, item.menu)}>{item.panel(close)}</div>}
  </div>;
}

/** 選択肢の一覧の中を ↑↓ で移る。 */
function moveInMenu(event: ReactKeyboardEvent<HTMLElement>, menu: boolean): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!menu || !step) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(index + step + items.length) % items.length]?.focus();
}

function keepAwakeItem(status: KeepAwakeStatus, onChange: (mode: KeepAwakeMode) => void): StatusItem {
  return {
    key: 'keep-awake', className: status.mode === 'off' ? 'native-status-keep-awake is-off' : 'native-status-keep-awake', label: 'スリープさせない', menu: true, active: status.active,
    text: `${keepAwakeSummary(status)}${status.active ? '（今は Mac を眠らせないようにしています）' : ''}`,
    trigger: <Icon name="coffee" />,
    panel: close => KEEP_AWAKE_CHOICES.map(choice => <button key={choice.mode} type="button" role="menuitemradio" aria-checked={choice.mode === status.mode}
      className="native-status-menu-item" onClick={() => { onChange(choice.mode); close(true); }}>
      <strong>{choice.label}</strong><span>{choice.detail}</span>
    </button>),
  };
}

function updateItem(update: AppUpdateStatus, onDismiss: () => void): StatusItem {
  return {
    key: 'update', className: 'native-status-update', label: '新しい版', menu: false, text: `新しい版 ${update.latest}`,
    trigger: <span className="native-status-badge"><Icon name="download" size={12} />{update.latest}</span>,
    panel: close => <div className="native-status-card">
      <strong>Harness Editor {update.latest} が出ています</strong>
      <p>今の版は {update.current} です。配布ページから入れ直すと新しい版になります。案件と設定はそのまま残ります。</p>
      <div className="native-status-card-actions">
        <a className="native-status-card-primary" data-autofocus href={update.url} target="_blank" rel="noreferrer" onClick={() => close(false)}>配布ページを開く<Icon name="external" size={12} /></a>
        <button type="button" className="native-status-card-secondary" onClick={() => { onDismiss(); close(false); }}>この版は案内しない</button>
      </div>
    </div>,
  };
}

const TOOL_LABELS: Record<AiToolId, string> = AI_TOOL_NAMES;

/** 最終更新の時刻（「14:05」）。読めなければ空。 */
function clock(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const date = new Date(time);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function UsagePanel({ label, usage, onRefresh }: { label: string; usage: ToolUsage; onRefresh: () => Promise<unknown> }) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => { setRefreshing(true); try { await onRefresh(); } finally { setRefreshing(false); } };
  const updated = clock(usage.updatedAt);
  return <div className="native-status-card">
    <strong>{label} の使用量</strong>
    {usage.windows.map(window => <div key={window.label} className="native-status-meter">
      <div className="native-status-meter-head"><span>{window.label}</span><span>{Math.round(window.usedPercent)}% 使用</span></div>
      <div className="native-status-meter-track" role="meter" aria-label={`${window.label}の使用量`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(window.usedPercent)}
        data-level={usageLevel(window.usedPercent)}>
        <span style={{ width: `${Math.max(0, Math.min(100, window.usedPercent))}%` }} />
      </div>
      <small>あと {untilReset(window.resetsAt, new Date())}でリセット</small>
    </div>)}
    <p>{label === 'Claude' ? 'AI タブの Claude が答えるたびに更新します。' : 'Codex の会話の記録から読みます。'}上限に近づくと AI が止まることがあります。</p>
    <div className="native-status-card-foot">
      <span>{updated && `最終更新 ${updated}`}</span>
      <button type="button" className="native-status-card-secondary" data-autofocus disabled={refreshing} aria-busy={refreshing} onClick={() => void refresh()}>
        <Icon name={refreshing ? 'loader' : 'refresh'} size={12} />{refreshing ? '更新中…' : '更新'}
      </button>
    </div>
  </div>;
}

function usageItem(tool: 'claude' | 'codex', usage: ToolUsage, onRefresh: () => Promise<unknown>): StatusItem {
  const label = TOOL_LABELS[tool];
  return {
    key: `usage-${tool}`, className: 'native-status-usage', label: `${label} の使用量`, menu: false, active: topUsage(usage) >= 80,
    text: usageText(label, usage), trigger: <UsageChip tool={tool} usage={usage} />,
    panel: () => <UsagePanel label={label} usage={usage} onRefresh={onRefresh} />,
  };
}

function resourceItem(resources: ResourceSnapshot): StatusItem {
  const lowDisk = !!resources.disk && resources.disk.freeBytes < LOW_DISK_BYTES;
  const parts = [resources.disk && `空き ${formatBytes(resources.disk.freeBytes)}`, resources.supported ? `メモリ ${formatBytes(resources.total.memoryBytes)}` : null].filter(Boolean);
  return {
    key: 'resources', className: 'native-status-resources', label: '資源の一覧', menu: false, active: lowDisk,
    text: parts.length ? parts.join(' · ') : '資源の一覧',
    trigger: <><Icon name="disk" />{resources.disk && <span className="native-status-num">{formatBytes(resources.disk.freeBytes)}</span>}</>,
    panel: () => <div className="native-status-card">
      <strong>資源の一覧</strong>
      {resources.supported && resources.groups.length > 0 && <table className="native-status-table">
        <thead><tr><th scope="col">種類</th><th scope="col">CPU</th><th scope="col">メモリ</th></tr></thead>
        <tbody>{resources.groups.map(group => <tr key={group.kind}>
          <th scope="row">{group.label}{group.count > 1 && <small> ×{group.count}</small>}</th>
          <td>{Math.round(group.cpuPercent)}%</td><td>{formatBytes(group.memoryBytes)}</td>
        </tr>)}</tbody>
        <tfoot><tr><th scope="row">合計</th><td>{Math.round(resources.total.cpuPercent)}%</td><td>{formatBytes(resources.total.memoryBytes)}</td></tr></tfoot>
      </table>}
      {!resources.supported && <p>この機械では CPU とメモリを測れません。</p>}
      {resources.disk && <div className="native-status-meter">
        <div className="native-status-meter-head"><span>案件の保存先の空き</span><span>{formatBytes(resources.disk.freeBytes)} / {formatBytes(resources.disk.totalBytes)}</span></div>
        <div className="native-status-meter-track" role="meter" aria-label="ディスクの使用量" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={resources.disk.totalBytes ? Math.round((1 - resources.disk.freeBytes / resources.disk.totalBytes) * 100) : 0}>
          <span style={{ width: `${resources.disk.totalBytes ? Math.min(100, (1 - resources.disk.freeBytes / resources.disk.totalBytes) * 100) : 0}%` }} />
        </div>
        {lowDisk && <small>空きが少なくなっています。書き出しが途中で止まることがあります。</small>}
      </div>}
      <p>CPU は 1 コアを 100% として数えます。</p>
    </div>,
  };
}

/** 丸い進み具合の印（はじめての手順）。 */
function ProgressRing({ done, total }: { done: number; total: number }) {
  const r = 5, length = 2 * Math.PI * r;
  return <svg className="native-status-ring" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
    <circle cx="7" cy="7" r={r} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth="2" />
    <circle cx="7" cy="7" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${length * done / total} ${length}`} transform="rotate(-90 7 7)" />
  </svg>;
}

function milestoneItem(state: ReturnType<typeof useMilestones>): StatusItem | null {
  const doneCount = MILESTONES.filter(item => state.done[item.id]).length;
  if (state.dismissed || doneCount === MILESTONES.length) return null;
  return {
    key: 'milestones', className: 'native-status-milestones', label: 'はじめての手順', menu: false,
    text: `はじめての手順 ${doneCount}/${MILESTONES.length}`,
    trigger: <><ProgressRing done={doneCount} total={MILESTONES.length} /><span className="native-status-num">{doneCount}/{MILESTONES.length}</span></>,
    panel: close => <div className="native-status-card">
      <strong>はじめての手順</strong>
      <p>1 本を作って書き出すまでの流れです。操作すると自動で印が付きます。</p>
      <ol className="native-status-steps">
        {MILESTONES.map(item => <li key={item.id} data-done={state.done[item.id] ? 'true' : 'false'}>
          <span className="native-status-check" aria-hidden="true">{state.done[item.id] && <Icon name="check" size={10} strokeWidth={2.4} />}</span>
          <span><strong>{item.label}</strong><small>{item.detail}</small></span>
          <span className="native-status-sr">{state.done[item.id] ? '（済み）' : '（まだ）'}</span>
        </li>)}
      </ol>
      <div className="native-status-card-actions">
        <button type="button" className="native-status-card-secondary" onClick={() => { dismissMilestones(); close(false); }}>もう出さない</button>
      </div>
    </div>,
  };
}

/** /api/ai/tools の答えのうち、帯で使う形の物だけ。 */
function parseTools(value: unknown): ToolInfo[] | null {
  const tools = (value as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return null;
  return tools.filter((tool): tool is ToolInfo => !!tool && isAiToolId((tool as ToolInfo).id) && typeof (tool as ToolInfo).installed === 'boolean');
}

/** 次に頼む AI のメニューの項目（束 A O6）。導入状況が読めない AI は選べるものとして出す。 */
export function aiPickerItems(choice: AiToolId, tools: readonly ToolInfo[] | null, usage: AiUsageStatus | undefined,
  onChoose: (tool: AiToolId) => void, onInstall: () => void, onSettings: () => void): NativeMenuItem[] {
  return [
    ...AI_TOOL_IDS.map((id, index): NativeMenuItem => {
      const info = tools?.find(tool => tool.id === id);
      const label = info?.label ?? TOOL_LABELS[id];
      const toolUsage = id === 'claude' || id === 'codex' ? usage?.[id] : undefined;
      const ready = !info || toolButtonState(info) === 'ready';
      return {
        label, icon: <AiMark tool={id} size={14} />, groupLabel: index === 0 ? '次に頼む AI' : undefined, testId: `ai-picker-${id}`,
        ...(ready
          ? { checked: id === choice, run: () => onChoose(id), trailing: toolUsage && <UsageBar percent={topUsage(toolUsage)} className="is-short" /> }
          : { ariaLabel: `${label} を入れる`, run: onInstall, trailing: <span className="native-ai-picker-install">入れる</span> }),
      };
    }),
    { label: 'AI の設定', icon: 'settings', separatorBefore: true, run: onSettings, testId: 'ai-picker-settings' },
  ];
}

/** 帯の左の「次に頼む AI」のチップ。選ぶと sme.aiTool に保存し、AI タブにも届く（aiToolChoice）。 */
function AiToolPicker({ usage }: { usage?: AiUsageStatus }) {
  const choice = useAiToolChoice();
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const load = useCallback(() => {
    void fetch('/api/ai/tools').then(response => response.ok ? response.json() : null).then(body => { const next = parseTools(body); if (next) setTools(next); }).catch(() => { /* 読めない間は選べるものとして出す */ });
  }, []);
  // 導入確認は一覧を開いた時だけ（onOpenChange）。帯はホームにも出るので、描いただけでは呼ばない（I-2: ホームでは AI の導入確認すら呼ばない）。
  const label = tools?.find(tool => tool.id === choice)?.label ?? TOOL_LABELS[choice];
  return <>
    <NativeMenuButton className="native-ai-picker" label={`次に頼む AI: ${label}`} side="top" align="start"
      items={aiPickerItems(choice, tools, usage, saveAiToolChoice, () => setSetupOpen(true), () => setSetupOpen(true))}
      onOpenChange={open => { if (open) load(); }}
      buttonProps={{ className: 'native-status-button native-ai-chip', 'data-tooltip': `次に頼む AI: ${label}`, 'data-tooltip-side': 'top' }}>
      <AiMark tool={choice} size={8} /><span className="native-ai-chip-name">{label}</span><Icon name="chevron-down" size={12} />
    </NativeMenuButton>
    {setupOpen && <AiSetupDialog onClose={() => { setSetupOpen(false); load(); }} onFinish={() => { setSetupOpen(false); load(); }} />}
  </>;
}

/** 「+N」の札の幅の見込み（測る前の値。測れたら測った値）。 */
const CHIP_ESTIMATE = 32;
const ITEM_GAP = 2;

/** 右側の項目を窓に収める（入らない分は右から順に隠す）。隠した項目も測れるように描いたまま見えなくする。 */
function useStatusOverflow(count: number, keys: string) {
  const area = useRef<HTMLDivElement>(null), chip = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(count);
  const measure = useCallback(() => {
    const host = area.current;
    if (!host) return;
    const items = [...host.querySelectorAll<HTMLElement>(':scope > [data-status-item]')];
    const widths = items.map(item => item.offsetWidth);
    // 幅が 0（まだ並べていない・試験の jsdom）の間はまとめない。
    const next = host.clientWidth > 0 ? fitStatusItems(widths, host.clientWidth, chip.current?.offsetWidth || CHIP_ESTIMATE, ITEM_GAP) : count;
    setVisible(value => value === next ? value : next);
  }, [count]);
  useLayoutEffect(() => { measure(); }, [measure, count, keys]);
  useEffect(() => {
    const host = area.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(host);
    return () => observer.disconnect();
  }, [measure]);
  return { area, chip, visible: Math.min(visible, count) };
}

/** 「+N」の札。押すと隠れた項目を全部、見出し付きで出す。 */
function OverflowChip({ items, chipRef }: { items: StatusItem[]; chipRef: React.RefObject<HTMLDivElement> }) {
  const overflow: StatusItem = {
    key: 'overflow', className: 'native-status-overflow', label: '帯のほかの項目', menu: false,
    text: `ほか ${items.length} 件`, tooltip: items.map(item => item.text).join(' / '),
    trigger: <span className="native-status-num">+{items.length}</span>,
    panel: close => <div className="native-status-card native-status-overflow-list">
      {items.map(item => <section key={item.key} aria-label={item.label} data-overflow-item={item.key}>
        <h4>{item.label}</h4>
        <div onKeyDown={event => moveInMenu(event, item.menu)} role={item.menu ? 'menu' : undefined} aria-label={item.menu ? item.label : undefined}>{item.panel(close)}</div>
      </section>)}
    </div>,
  };
  return <div ref={chipRef} className="native-status-overflow-host"><StatusPopover item={overflow} /></div>;
}

export function NativeStatusBar({ pollMs, onSettings }: { pollMs?: number; onSettings?: () => void } = {}) {
  const [status, setStatus, refresh] = useSystemStatus(pollMs);
  const [message, setMessage] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(readDismissed);
  const [updateSignal, setUpdateSignal] = useState(0);
  const milestones = useMilestones();
  const update = status?.update?.state === 'available' && status.update.latest !== dismissed ? status.update : null;
  const dismissUpdate = (version: string) => {
    setDismissed(version);
    try { localStorage.setItem(UPDATE_DISMISSED_KEY, version); } catch { /* 覚えられなくても今の画面では消す */ }
  };
  const showMessage = useCallback((text: string) => setMessage(text), []);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 6000);
    return () => window.clearTimeout(timer);
  }, [message]);
  // 「…」の「新しい版を確かめる」: 配布を今すぐ読み直させ（数秒ごとの読み直しは覚えている結果だけ）、出ていれば案内を開く（案内しないにした版でも開く）。無ければ帯に一言。
  useEffect(() => {
    const checkNow = async (): Promise<SystemStatus | null> => {
      try {
        const response = await fetch('/api/system/update-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!response.ok) return null;
        const next = parseSystemStatus(await response.json());
        if (next) setStatus(next);
        return next;
      } catch { return null; }
    };
    const check = () => void checkNow().then(next => {
      if (next?.update?.state === 'available') {
        setDismissed(value => value === next.update!.latest ? null : value);
        setUpdateSignal(value => value + 1);
        showMessage(`新しい版 ${next.update.latest} が出ています`);
      } else if (next?.updateCheck?.state === 'none') showMessage(`新しい版はありません（今の版 ${next.updateCheck.current}）`);
      else if (next) showMessage('この版では新しい版を確かめられません');
      else showMessage('確かめられませんでした');
    });
    window.addEventListener(UPDATE_CHECK_EVENT, check);
    return () => window.removeEventListener(UPDATE_CHECK_EVENT, check);
  }, [setStatus, showMessage]);
  const changeKeepAwake = async (mode: KeepAwakeMode) => {
    setMessage(null);
    try {
      const response = await fetch('/api/system/keep-awake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
      if (!response.ok) throw new Error(String(response.status));
      const body = parseSystemStatus(await response.json());
      if (!body) throw new Error('shape');
      setStatus({ ...(status ?? body), keepAwake: body.keepAwake });
    } catch {
      setMessage('切り替えられませんでした');
    }
  };
  // 右側は左から: AI の使用率 → 空き容量 → 新しい版 → スリープさせない → はじめての手順。入らない時は右から「+N」へ。
  const items: StatusItem[] = [
    ...USAGE_TOOLS.flatMap(tool => { const usage = status?.usage?.[tool.id]; return usage ? [usageItem(tool.id, usage, refresh)] : []; }),
    ...(status?.resources ? [resourceItem(status.resources)] : []),
    ...(update ? [updateItem(update, () => dismissUpdate(update.latest!))] : []),
    ...(status?.keepAwake.supported ? [keepAwakeItem(status.keepAwake, mode => void changeKeepAwake(mode))] : []),
    ...[milestoneItem(milestones)].filter((item): item is StatusItem => item !== null),
  ];
  const { area, chip, visible } = useStatusOverflow(items.length, items.map(item => `${item.key}:${item.text}`).join('|'));
  return <footer className="native-status-bar" aria-label="状態の帯">
    <div className="native-status-left">
      {onSettings && <button type="button" className="native-status-icon" aria-label="設定" data-tooltip="設定" data-shortcut="⌘ ," data-tooltip-side="top" onClick={onSettings}><Icon name="settings" /></button>}
      <AiToolPicker usage={status?.usage} />
      {message && <span className="native-status-error" role="status">{message}</span>}
    </div>
    <div className="native-status-right" ref={area}>
      {items.map((item, index) => <StatusPopover key={item.key} item={item} hidden={index >= visible} openSignal={item.key === 'update' ? updateSignal : 0} />)}
      {visible < items.length && <OverflowChip items={items.slice(visible)} chipRef={chip} />}
    </div>
  </footer>;
}
