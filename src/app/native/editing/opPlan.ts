import type { SequenceCommand } from '../../../core/sequence/commands';

/** 時間の範囲 [startFrame, endFrame)。 */
export interface Span { startFrame: number; endFrame: number }
/** 1 キーで送る編集。command は 1 件（複数の変更は batch 1 件 = Undo 1 回）。seekTo は成功後の再生位置、clearMarks は成功後にイン・アウトを消すか。 */
export interface OpCommand { command: SequenceCommand; seekTo?: number; clearMarks?: boolean; /** 成功した後に出す知らせ（部分実行。U11）。 */ afterNotice?: string }
/** null は何もしない、notice は送らずに知らせる文。 */
export type OpPlan = OpCommand | { notice: string } | null;
