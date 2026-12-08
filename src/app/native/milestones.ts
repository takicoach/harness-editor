import { useSyncExternalStore } from 'react';

/**
 * はじめてのチェックリスト（依頼書 .sdd/orca-features の候補 6。Orca のマイルストーンを参考にした）。
 * 1 本を作って書き出すまでの 5 つの手順を、実際の操作で自動で付ける。下端の帯の「はじめての手順 2/5」から開く。
 * 自分からは開かない（初回だけ勝手に出る UI は監査とチュートリアルの邪魔になるため）。全部済むか「もう出さない」で帯から消える。
 * 記録はこのブラウザの localStorage（harness-milestones-v1）。
 */
export const MILESTONES = [
  { id: 'open', label: '案件を開く', detail: 'ホームの一覧から案件を選んで「編集を始める」' },
  { id: 'cut', label: '要らない所を切る', detail: '分割・削除・無音カットのどれか' },
  { id: 'text', label: '文字を入れる・直す', detail: 'テロップを足す、文字や見た目を直す' },
  { id: 'ai', label: 'AI に頼む', detail: '右端の縦タブの AI を開く' },
  { id: 'export', label: '書き出す', detail: '右上の「書き出し」で動画にする' },
] as const;
export type MilestoneId = (typeof MILESTONES)[number]['id'];
export interface MilestoneState { done: Partial<Record<MilestoneId, true>>; dismissed: boolean }

export const MILESTONES_KEY = 'harness-milestones-v1';
const EVENT = 'harness-milestones';
const EMPTY: MilestoneState = { done: {}, dismissed: false };
let cache: { raw: string | null; state: MilestoneState } | null = null;

function read(): MilestoneState {
  let raw: string | null = null;
  try { raw = localStorage.getItem(MILESTONES_KEY); } catch { return EMPTY; }
  if (cache && cache.raw === raw) return cache.state;
  let state = EMPTY;
  try {
    const parsed = raw ? JSON.parse(raw) as { v?: unknown; done?: Record<string, unknown>; dismissed?: unknown } : null;
    if (parsed?.v === 1) {
      const done: MilestoneState['done'] = {};
      for (const item of MILESTONES) if (parsed.done?.[item.id] === true) done[item.id] = true;
      state = { done, dismissed: parsed.dismissed === true };
    }
  } catch { state = EMPTY; }
  cache = { raw, state };
  return state;
}

function write(state: MilestoneState): void {
  try { localStorage.setItem(MILESTONES_KEY, JSON.stringify({ v: 1, done: state.done, dismissed: state.dismissed })); } catch { return; }
  window.dispatchEvent(new Event(EVENT));
}

export function milestoneState(): MilestoneState { return read(); }

/** 手順が済んだ。済み・消した後は何もしない（書き込みを増やさない）。 */
export function markMilestone(id: MilestoneId): void {
  const state = read();
  if (state.done[id] || state.dismissed) return;
  write({ ...state, done: { ...state.done, [id]: true } });
}

export function dismissMilestones(): void { write({ ...read(), dismissed: true }); }

/** 文字のクリップの種類（src/core/sequence/model.ts の content.kind）。 */
export const TEXT_CLIP_KINDS: readonly string[] = ['telop', 'title'];

/** 編集の命令から、どの手順が済んだかを決める（文字は文字のクリップを扱う命令だけ）。 */
export function milestoneForCommand(operation: { type: string }, isTextClip: (clipId: string) => boolean): MilestoneId | null {
  if (operation.type === 'batch') {
    const commands = (operation as { commands?: unknown }).commands;
    const found = Array.isArray(commands) ? commands.map(item => milestoneForCommand(item as { type: string }, isTextClip)) : [];
    return found.find(id => id === 'cut') ?? found.find(id => id !== null) ?? null;
  }
  if (['split', 'ripple-delete', 'delete', 'apply-silence-cut'].includes(operation.type)) return 'cut';
  if (['fill-cut-captions', 'apply-text-style-all', 'set-text-style-hidden', 'restyle-captions'].includes(operation.type)) return 'text';
  if (operation.type === 'insert') {
    const clips = (operation as { clips?: Array<{ content?: { kind?: unknown } }> }).clips;
    if (Array.isArray(clips) && clips.some(clip => TEXT_CLIP_KINDS.includes(String(clip?.content?.kind)))) return 'text';
  }
  if (operation.type === 'update-clip') {
    const clipId = (operation as { clipId?: unknown }).clipId;
    if (typeof clipId === 'string' && isTextClip(clipId)) return 'text';
  }
  return null;
}

function subscribe(listener: () => void): () => void {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === MILESTONES_KEY) listener(); };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', storage); };
}

export function useMilestones(): MilestoneState {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
