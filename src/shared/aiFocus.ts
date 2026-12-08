/**
 * AI タブの土台: 画面の状況（どの案件の、どのモードを見ているか）の型。
 * 画面（ブラウザのページ 1 枚＝pageId）が 2 秒ごとにサーバへ送り、AI は harness-editor context で読む。
 */
import { z } from 'zod';
import type { AiToolId } from './aiToolId';

export const AI_MODES = ['video', 'slides', 'thumbnail'] as const;
export type AiMode = (typeof AI_MODES)[number];
export const AI_MODE_LABEL: Readonly<Record<AiMode, string>> = { video: '動画', slides: 'スライド', thumbnail: 'サムネ' };

const id = z.string().min(1).max(256);
const revision = z.number().int().nonnegative();
/** 書き込み先の照合情報。動画は編集画面の sessionId（harness-editor video read に渡す）、スライド・サムネは文書 ID・セッション・版。 */
export const aiScreenTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('video'), editorSessionId: id }).strict(),
  z.object({ kind: z.literal('slides'), documentId: id, sessionId: id, revision }).strict(),
  z.object({ kind: z.literal('thumbnail'), documentId: id, sessionId: id, revision, pageId: id.nullable() }).strict(),
]);
export type AiScreenTarget = z.infer<typeof aiScreenTargetSchema>;
export const aiScreenSchema = z.object({
  projectId: id,
  projectName: z.string().min(1).max(200),
  mode: z.enum(AI_MODES),
  target: aiScreenTargetSchema.nullable(),
  playheadSec: z.number().nonnegative().max(1_000_000).nullable(),
  selection: z.array(id).max(50),
  materials: z.string().max(400),
  /** 'home' はホーム（看板）の AI が「対象」に選んだ案件（編集画面は開いていない）。無ければ編集画面。 */
  place: z.literal('home').optional(),
}).strict();
export type AiScreen = z.infer<typeof aiScreenSchema>;
/** 画面の定期報告。seq はページの中の連番で、サーバは古い番号を捨てる。screen が null はホーム（案件を開いていない）。 */
export const aiFocusBeatSchema = z.object({ pageId: z.string().min(8).max(128), seq: z.number().int().nonnegative(), screen: aiScreenSchema.nullable() }).strict();
export type AiFocusBeat = z.infer<typeof aiFocusBeatSchema>;

export interface AiRequestPoint { projectId: string; projectName: string; mode: AiMode; at: number }
export interface AiContextRead { projectId: string | null; projectName: string | null; mode: AiMode | null; at: number; place?: 'home' }
export interface AiFocusPrimary { pageId: string; screen: AiScreen | null; updatedAt: number }
export interface AiFocusView { primary: AiFocusPrimary | null; request: AiRequestPoint | null; lastRead: AiContextRead | null }
/**
 * /api/ai/presence の応答。
 * called: 今の起動の後に AI がエディタを呼んだ（合言葉の通った harness-editor コマンドが来た）。
 * connected: AI が使える。called が true か、端末を開いた直後の harness-editor の試し打ち（cliCheck）が通っている。
 */
export interface AiPresence { terminal: 'idle' | 'running' | 'exited'; tool: AiToolId | null; called: boolean; connected: boolean; focus: AiFocusView;
  cliCheck?: { state: 'pending' | 'ok' | 'failed'; message: string | null } | null }


/** 「講義（サムネ）」の形。案件が無ければ「ホーム」、ホームで対象を選んでいれば「ホーム（対象: 講義）」。 */
export function aiScreenLabel(screen: { projectName: string | null; mode: AiMode | null; place?: 'home' } | null): string {
  if (!screen || screen.projectName === null || screen.mode === null) return 'ホーム';
  if (screen.place === 'home') return `ホーム（対象: ${screen.projectName}）`;
  return `${screen.projectName}（${AI_MODE_LABEL[screen.mode]}）`;
}

/** AI のログイン状態（/api/ai/login）。unknown は確かめられない（その時は起動を止めない）。 */
export type AiLoginState = 'ok' | 'missing' | 'unknown';
