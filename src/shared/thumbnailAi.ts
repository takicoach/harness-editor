/** サムネの AI の、サーバと画面が共有する型と決め方。 */
import { z } from 'zod';
import type { SequenceAsset } from '../core/sequence/model';
import type { Rational } from '../core/sequence/time';
import type { InstructionStatus } from './types';

export const THUMBNAIL_AI_KINDS = ['new', 'edit'] as const;
export type ThumbnailAiKind = (typeof THUMBNAIL_AI_KINDS)[number];
export const THUMBNAIL_AI_CUTOUTS = ['auto', 'yes', 'no'] as const;
export type ThumbnailAiCutout = (typeof THUMBNAIL_AI_CUTOUTS)[number];
export const THUMBNAIL_AI_CUTOUT_LABEL: Readonly<Record<ThumbnailAiCutout, string>> = { auto: 'AI に任せる', yes: 'あり', no: 'なし' };
/** 作業中の細かい段階。サーバが道具の呼び出しから付ける（researching は計画 3 の harness-editor thumbnail research が付ける）。 */
export type ThumbnailAiPhase = 'working' | 'researching' | 'reviewing';
/** AI の操作の上限。既存の 1 要求 50 操作から、サーバが足す操作（素材の登録・案の削除・追加・メイン）の 4 を引いた数。 */
export const THUMBNAIL_AI_MAX_OPS = 46;
export const THUMBNAIL_AI_MAX_FRAMES_PER_CALL = 12;
/** 1 つの依頼で残すコマの記録の数（古い順に捨てる）。 */
export const THUMBNAIL_AI_MAX_FRAME_REFS = 60;
/** 1 つの依頼の下書きの回数（手順は見直し 2 回まで。サーバは余裕を持たせて止める）。 */
export const THUMBNAIL_AI_MAX_PREVIEWS = 5;
/** 1 つの依頼の切り抜きを試す回数（人物が見つからなかった・失敗した回も数える）。切り抜いた画像は素材として残る（消さない）ので、試しすぎで案件を太らせない。 */
export const THUMBNAIL_AI_MAX_CUTOUTS = 3;
/** 1 つの依頼で参考画像を調べる回数と、分析を保存する件数（計画 3）。 */
export const THUMBNAIL_AI_MAX_RESEARCH = 3;
export const THUMBNAIL_AI_MAX_ANALYSES = 3;
/** harness-editor thumbnail research の記録。images は調べた画像の名前（分析の出どころに書く。YouTube は「YouTube: <題名>（<チャンネル>）」）。youtubeUsed は YouTube の画像を使った調べか（計画 4。無ければ偽）。 */
export interface ThumbnailAiResearch { at: string; orientation: 'landscape' | 'portrait'; images: string[]; calls: number; saved: number; youtubeUsed?: boolean }

export interface ThumbnailAiFrameRef { frameId: string; assetId: string; streamIndex: number; fingerprint: string; sourceTime: Rational; file: string }
/** harness-editor thumbnail cutout の結果。asset は案件の素材の置き場（.harness/assets）に入れた透過 PNG（元のコマと同じ大きさ）。確定の時にサーバがこの定義で素材を登録する。 */
export interface ThumbnailAiCutoutRef {
  cutoutId: string; asset: SequenceAsset; file: string; compareFile: string;
  source: { assetId: string; streamIndex: number; fingerprint: string; sourceTime: Rational };
  width: number; height: number; bounds: { x: number; y: number; width: number; height: number }; people: number;
}
/** 人物の切り抜きが使えるか（画面の「あり」と harness-editor thumbnail read）。使えない時は message に理由。 */
export interface ThumbnailAiCutoutState { available: boolean; message: string | null }
export interface ThumbnailAiApply {
  operationId: string; requestHash: string; status: 'applying' | 'saved' | 'save-failed' | 'conflict'; pageId: string;
  appliedRevision: number | null; savedRevision: number | null; message: string | null; evacuatedFile: string | null; at: string;
}
/** サムネの依頼の記録。書き込みの範囲はここに固定し、端末で答えても動かない。 */
export interface ThumbnailAiRequest {
  /** ボタンの依頼は受け箱の ID（inst-14）、端末から直接の依頼は d- で始まる。 */
  requestId: string; route: 'button' | 'direct'; projectId: string; documentId: string; kind: ThumbnailAiKind;
  /** 直す: 対象の案。新しい案: 入れ替える案（無ければ null）。 */
  targetPageId: string | null; targetPageName: string | null;
  /** targetPageId の中身の指紋（依頼の時点）。人がその案を変えたら確定を断る。 */
  targetFingerprint: string | null;
  cutout: ThumbnailAiCutout; note: string; phase: ThumbnailAiPhase;
  frames: ThumbnailAiFrameRef[]; nextFrame: number; previews: number; apply: ThumbnailAiApply | null; createdAt: string; updatedAt: string;
  /** 計画 2。計画 1 で作った記録には無い（無ければ空・1・0 とみなす）。cutoutAttempts は切り抜きを始めた回数（撮る前に数え、失敗も入る）。 */
  cutouts?: ThumbnailAiCutoutRef[]; nextCutout?: number; cutoutAttempts?: number;
  /** 計画 3。調べていない依頼には無い。 */
  research?: ThumbnailAiResearch;
}
export type ThumbnailAiStatus = 'pending' | 'working' | 'researching' | 'reviewing' | 'done' | 'failed';
export const THUMBNAIL_AI_STATUS_LABEL: Readonly<Record<ThumbnailAiStatus, string>> = {
  pending: '送信待ち（AI タブで Enter）', working: '作業中', researching: '競合を調べています', reviewing: '仕上がりを確認中', done: '完了', failed: '失敗',
};
/** 画面に出す状態。確定の結果を最優先し、次に受け箱（ボタンの依頼だけ）、最後に作業の段階。 */
export function thumbnailAiStatus(request: ThumbnailAiRequest, inbox: { status: InstructionStatus; reply: string | null } | null): { status: ThumbnailAiStatus; message: string | null } {
  const apply = request.apply;
  if (apply?.status === 'saved') return { status: 'done', message: inbox?.reply ?? null };
  if (apply?.status === 'save-failed' || apply?.status === 'conflict') return { status: 'failed', message: apply.message };
  if (inbox?.status === 'failed') return { status: 'failed', message: inbox.reply };
  if (inbox?.status === 'done') return { status: 'done', message: inbox.reply };
  if (inbox?.status === 'pending') return { status: 'pending', message: null };
  return { status: request.phase, message: null };
}
export function isFinalThumbnailAiStatus(status: ThumbnailAiStatus): boolean { return status === 'done' || status === 'failed'; }
/** AI タブの入力欄に貼る依頼文（受け箱が末尾に「（依頼 #番号）」を足す）。 */
export function thumbnailAiRequestText(input: { kind: ThumbnailAiKind; targetName: string | null; cutout: ThumbnailAiCutout; note: string }): string {
  const what = input.kind === 'new' ? '新しい案を作って' : `${input.targetName ?? '選んでいる案'} を直して`;
  const details = [input.kind === 'new' && input.targetName ? `${input.targetName} と入れ替え` : null, `切り抜き: ${THUMBNAIL_AI_CUTOUT_LABEL[input.cutout]}`].filter(Boolean).join('・');
  return `サムネ: ${what}（${details}）${input.note.replace(/\s+/g, ' ').trim()}`;
}
/** 画面のボタンの入力。pageId は 直す: 選んでいる案、新しい案: 入れ替える案（案が 3 つの時だけ。それ以外は null）。 */
export const thumbnailAiButtonSchema = z.object({
  projectId: z.string().min(1).max(256), kind: z.enum(THUMBNAIL_AI_KINDS), pageId: z.string().min(1).max(256).nullable(),
  cutout: z.enum(THUMBNAIL_AI_CUTOUTS), note: z.string().max(100),
  requestId: z.string().regex(/^[a-zA-Z0-9-]{16,128}$/), requestCreatedAt: z.number().int().nonnegative(),
}).strict();
export type ThumbnailAiButtonInput = z.infer<typeof thumbnailAiButtonSchema>;
/** 画面が照会で受け取る形。cutout は読み込み前・古い返事では無い（その間は「あり」を選べ、サーバが断る）。 */
/** canForce: 届ける前の依頼で「今すぐ届ける」を出すか（Codex の前の依頼待ち。設計 3.3）。 */
export interface ThumbnailAiLatest { request: ThumbnailAiRequest | null; status: ThumbnailAiStatus | null; label: string | null; message: string | null; cutout?: ThumbnailAiCutoutState; canForce?: boolean }
/** 参考画像の置き場の要約（計画 3）。画面の「参考画像」と harness-editor thumbnail read が使う。 */
export interface ThumbnailReferenceSummary { orientation: 'landscape' | 'portrait'; folderName: string; count: number; bytes: number }
