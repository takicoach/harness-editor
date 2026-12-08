/**
 * 「次に頼む AI」（sme.aiTool）を部品の間で共有する（束 A O6）。
 * 下端の帯の AI の切り替えと、AI タブ（AiTerminal）の切り替えのどちらで変えても、もう一方へ届く。
 * 保存先は今までどおり localStorage の AI_TOOL_STORAGE_KEY（編集指示の依頼・AI の準備も同じ値を読む）。
 * 同じ窓の中は合図（AI_TOOL_CHOICE_EVENT）、別の窓は storage の合図で知る。
 */
import { useSyncExternalStore } from 'react';
import { DEFAULT_AI_TOOL, isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { AI_TOOL_STORAGE_KEY } from './aiToolSwitcher';

export const AI_TOOL_CHOICE_EVENT = 'harness:ai-tool-choice';

/** 保存されている選択（無い・読めない・知らない値なら null）。 */
export function loadAiToolChoice(): AiToolId | null {
  try { const saved = localStorage.getItem(AI_TOOL_STORAGE_KEY); return isAiToolId(saved) ? saved : null; } catch { return null; }
}

/** 選択を保存して、同じ窓の部品へ知らせる。 */
export function saveAiToolChoice(tool: AiToolId): void {
  try { localStorage.setItem(AI_TOOL_STORAGE_KEY, tool); } catch { /* 覚えられなくても今の画面には知らせる */ }
  notifyAiToolChoice(tool);
}

/** 既に保存した後で知らせだけ送る（保存を自分で書く所から呼ぶ）。 */
export function notifyAiToolChoice(tool: AiToolId): void {
  window.dispatchEvent(new CustomEvent<AiToolId>(AI_TOOL_CHOICE_EVENT, { detail: tool }));
}

/** 変わった合図を受ける（AI タブは合図にだけ反応する。描き直しのたびの読み直しでは切り替えない）。 */
export function subscribeAiToolChoice(listener: (tool: AiToolId) => void): () => void {
  const local = (event: Event) => { const tool = (event as CustomEvent<unknown>).detail; if (isAiToolId(tool)) listener(tool); };
  const other = (event: StorageEvent) => { if (event.key === AI_TOOL_STORAGE_KEY && isAiToolId(event.newValue)) listener(event.newValue); };
  window.addEventListener(AI_TOOL_CHOICE_EVENT, local);
  window.addEventListener('storage', other);
  return () => { window.removeEventListener(AI_TOOL_CHOICE_EVENT, local); window.removeEventListener('storage', other); };
}

const snapshot = () => loadAiToolChoice() ?? DEFAULT_AI_TOOL;

/** 今の選択（保存が無ければ既定の AI）。変わると描き直す。 */
export function useAiToolChoice(): AiToolId {
  return useSyncExternalStore(subscribeAiToolChoice, snapshot, () => DEFAULT_AI_TOOL);
}
