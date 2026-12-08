/**
 * 案件を切り替える時に、次の編集画面へ引き継ぐ欄の状態（2026-11-18 計画 project-switch-loading の Task 2）。
 * 編集画面は案件ごとに作り直す（案件ごとの状態を持ち越さないため）。欄のどのタブを開いていたかは案件の中身ではないので引き継ぎ、
 * 切り替えの間も同じ欄・同じタブ（AI タブを開いていたなら AI タブ）が見えたままにする。
 * 離れる時（beforeLeave）に書き、次の編集画面が最初の描画で読む。ホームへ戻る時は消す（ホームから最初に開く時は今までどおり）。
 */
export type LeftTab = 'projects' | 'materials' | 'history' | 'info' | 'markers' | 'effects';
/** 追加の編集配置の左下だけにあるタブ。Harness 配置では開けない。 */
export const isTrackOnlyLeftTab = (tab: LeftTab): boolean => tab !== 'projects' && tab !== 'materials';
export type DockTab = 'transcript' | 'script' | 'properties' | 'notes' | 'mixer';
export const dockTabFor = <T extends string>(tab: T, mode: string, editNotes = true): T | 'properties' =>
  tab === 'notes' && (!editNotes || mode !== 'finish') ? 'properties' : tab;
export interface WorkspaceCarry { leftTab: LeftTab; rightTab: DockTab | 'ai'; lastDockTab: DockTab }
export type WorkspaceCarryRef = { current: WorkspaceCarry | null };
