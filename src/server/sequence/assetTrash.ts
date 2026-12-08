import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import { sequenceAssetReferences } from '../../core/sequence/assetReferences';
import { HttpError } from '../http';
import {
  emptyTrash, isAssetTrashEntry, listTrash, listTrashForChange, moveAssetBundleToTrash, moveToTrash, restoreAssetBundleFromTrash, restoreFromTrash,
  type AssetTrashEntry, type TrashEntry,
} from '../trashStore';
import { importSequenceAsset, registeredSequenceAssets, verifiedSequenceAssetPath, withImportRole } from './assets';
import { SequenceError } from '../../core/sequence/errors';
import { isSequenceReferenceFile, withSequenceReferenceLock } from './references';
import type { SequenceService } from './service';
import { SequenceStore } from './store';
import { projectPathKey, sequenceDocumentFiles, VersionSnapshotReadError, versionsReferencing, withSaveLockForPurge, type VersionEntry } from './versions';
import { copyJobsRoot, mediaCopyJobs } from './mediaCopy/jobs';

/**
 * 新しい編集画面の素材のゴミ箱（設計 2026-10-15「素材のゴミ箱を新しい編集画面で従来通りに」）。
 * - 移す: 「案件から外す」（remove-asset）で編集中の文書から外した素材の本体と台帳を、案件の .trash へ組で移す。
 * - 戻す: 組ごと元の場所へ戻し、同じ要求の中で編集セッションへ入れる（入れられなければファイルをゴミ箱へ戻す）。
 * - 完全削除: 編集中の文書に入っている・保存済みの文書が使っている・版の履歴に残る版が使っている素材の分は消さない。
 * 旧画面で捨てた素材（kind se/image/bgm/video）も同じ一覧に出し、戻すと public/ の元の場所へ戻して取り込む。
 *
 * 条件の確かめと移動の間に await を挟まない（編集の受け付け・保存はサーバーの同期処理なので、間に他の要求が入らない）。
 */

const MANAGED_FILE = /^\.harness\/assets\/[a-f0-9]{64}\.[a-z0-9]+$/;
const LEGACY_KINDS: Record<string, { label: string; role: 'effect' | 'music' | null }> = {
  se: { label: '効果音', role: 'effect' }, bgm: { label: 'BGM', role: 'music' }, image: { label: '画像', role: null }, video: { label: '動画', role: null },
};
const MEDIA_LABELS: Record<string, string> = { video: '動画', image: '画像', lut: 'LUT', effect: '効果音', music: 'BGM', audio: '音声' };

export interface AssetTrashListItem { id: string; name: string; type: string; deletedAt: string; link: boolean }

function listItem(entry: TrashEntry): AssetTrashListItem {
  if (isAssetTrashEntry(entry)) return { id: entry.id, name: entry.displayName, type: MEDIA_LABELS[entry.mediaType] ?? '素材', deletedAt: entry.deletedAt, link: entry.link };
  return { id: entry.id, name: entry.name, type: LEGACY_KINDS[entry.kind]?.label ?? 'ファイル', deletedAt: entry.deletedAt, link: false };
}
/** 案件のゴミ箱の一覧（新しい順）。素材の組は素材名、旧画面のものはファイル名で出す。 */
export function listAssetTrash(directory: string): AssetTrashListItem[] {
  return listTrash(directory).map(listItem);
}

/** 一覧に出す種類。効果音・BGM は取り込んだ時の役割（由来）で見分ける。 */
function mediaTypeOf(asset: SequenceAsset): string {
  if (asset.kind === 'lut') return 'lut';
  if (asset.kind === 'image') return 'image';
  if (asset.streams.some(stream => stream.kind === 'video')) return 'video';
  if (asset.origin?.kind === 'import') return asset.origin.role === 'effect' ? 'effect' : 'music';
  return 'audio';
}

/** 編集中の文書（サーバーの編集セッション）。画面の編集セッションと違えば 409。 */
function editingDocument(directory: string, sessions: SequenceService, sessionId: string) {
  return sessions.inspect(directory, sessionId).document;
}
/** 保存済みの文書（.harness/project.v2.json）でその素材が使われている箇所の数。名前が素材一覧に残っているだけは数えない。 */
function savedReferenceCount(directory: string, assetId: string): number {
  // 確かめられない時は「使っていない」とせず断る（読めなければ 503・不正なら 409）。
  const saved = savedForCheck(directory, 'ゴミ箱へ移す');
  return saved ? sequenceAssetReferences(saved.document, assetId).length : 0;
}

/**
 * 素材をゴミ箱へ移す。満たさなければ 409 で、何も動かさない:
 * 登録済みであること・編集中の文書の素材一覧に無いこと（先に「案件から外す」）・保存済みの文書が使っていないこと。
 * リンク素材はリンクそのものを移し、リンク先の元ファイルには触れない（参照台帳の変更の鍵の中で動かす）。
 */
export async function moveSequenceAssetToTrash(directory: string, sessions: SequenceService, input: { sessionId: string; assetId: string },
  options: { copying?(directory: string): ReadonlySet<string> } = {}): Promise<AssetTrashListItem> {
  const copying = options.copying ?? (dir => mediaCopyJobs.activeAssetIds(copyJobsRoot(dir)));
  const asset = (await registeredSequenceAssets(directory)).find(item => item.id === input.assetId);
  if (!asset) throw new HttpError(409, 'この素材は取り込み済みの素材として見つからないため、ゴミ箱へ移せません');
  const link = isSequenceReferenceFile(asset.file);
  if (!link && !MANAGED_FILE.test(asset.file)) throw new HttpError(409, 'この素材はゴミ箱へ移せない場所にあります');
  const move = (): AssetTrashEntry => {
    if (editingDocument(directory, sessions, input.sessionId).assets.some(item => item.id === asset.id))
      throw new HttpError(409, `「${asset.name}」はまだ案件に入っています。先に案件から外してください`);
    // このエディターが速いドライブへコピー中の素材（コピーの最後に台帳をつなぎ直すため、台帳が消えるとコピーが失敗する）。
    if (copying(directory).has(asset.id)) throw new HttpError(409, `「${asset.name}」は速いドライブへコピー中です。コピーが終わってから、もう一度ゴミ箱へ移してください`);
    const used = savedReferenceCount(directory, asset.id);
    if (used > 0) throw new HttpError(409, `「${asset.name}」は保存済みの内容で ${used} 箇所使われています。保存してから、もう一度ゴミ箱へ移してください`);
    return moveAssetBundleToTrash(directory, asset.file, {
      companions: [`${basename(asset.file)}.json`], assetId: asset.id, displayName: asset.name, mediaType: mediaTypeOf(asset),
    }, { link });
  };
  return listItem(link ? await withSequenceReferenceLock(directory, move) : move());
}

/** 戻した素材の台帳が読め、記録どおりの素材として一覧に出るかを確かめる。 */
async function restoredAsset(directory: string, entry: AssetTrashEntry): Promise<SequenceAsset | undefined> {
  try { return (await registeredSequenceAssets(directory)).find(item => item.id === entry.assetId && item.file === entry.originalPath); }
  catch { return undefined; }
}

/** 使われている理由。editing＝編集中の文書の素材一覧にある・saved＝保存済みの文書が使っている・unknown＝確かめられない（使われているとみなす）。 */
type UseReason = 'editing' | 'saved' | 'unknown';
/** 巻き戻しの結果。in-use＝使われているので動かさなかった・untouched＝戻し先に同じ中身があり何も動かしていなかった。 */
type UndoOutcome = { state: 'moved' } | { state: 'untouched' } | { state: 'in-use'; reason: UseReason };
/**
 * 戻した素材と、文書へ入れられなかった時に戻す前へ戻す手順。undo は stillUsed を**移動の直前に同期で**確かめる
 * （リンク素材は参照台帳の鍵の中で。鍵を待つ間に別の要求が素材を文書へ戻しても、確かめた結果が古くならない）。
 */
interface Restored {
  asset: SequenceAsset; name: string; undo(stillUsed: () => UseReason | null): Promise<UndoOutcome>; done(): void;
  /** 巻き戻しに失敗した後の、ファイルの在りか（案内文）と、元の場所に残った素材（「外した素材」の枠へ載せる候補）。 */
  left(): { text: string; asset?: SequenceAsset };
}

/**
 * 復元を断る時の失敗。編集の失敗（SequenceError）が理由なら code・targets を残す（状態コードは共通の対応にそろえる）。
 * ファイルを元の場所に残し、編集中の文書に素材が無ければ素材を載せて返し、画面はそれを「外した素材」の枠に入れる
 * （枠の「ゴミ箱へ移す」→ ゴミ箱 → 復元、でやり直せる。ファイルだけ残って見えない状態を作らない）。
 */
export class AssetRestoreError extends HttpError {
  constructor(status: number, message: string, readonly details: { asset?: SequenceAsset; code?: string; targets?: readonly string[] } = {}) {
    super(status, message); this.name = 'AssetRestoreError';
  }
  get asset(): SequenceAsset | undefined { return this.details.asset; }
  get code(): string | undefined { return this.details.code; }
  get targets(): readonly string[] | undefined { return this.details.targets; }
}
/** 編集の失敗の状態コード（api.ts の共通の対応と同じ）。 */
const sequenceErrorStatus = (error: SequenceError) => error.code === 'REVISION_CONFLICT' ? 409 : error.code === 'MISSING_TARGET' ? 404 : 400;

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const fileExists = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };
/** 後片付け（ゴミ箱の分を消すなど）の失敗は、済んだ操作を失敗にしない。警告だけ残す。 */
function settle(restored: Restored): void {
  try { restored.done(); }
  catch (error) { console.warn(`[sme] 素材のゴミ箱の片付けに失敗しました（「${restored.name}」の復元自体は済んでいます）`, error); }
}

/**
 * ゴミ箱から戻し、同じ要求の中で編集セッションへ入れる（register-assets）。返すのはセッションの状態（/register と同じ形）に素材 ID を足したもの。
 * ファイルだけ戻って文書に入らない途中の状態を作らない: 戻した素材の確認（台帳・中身）か register-assets が失敗したら（版の食い違い・
 * 要求の中断など）、戻したファイルをゴミ箱へ戻してから失敗を返す（新しい項目になってよい）。戻し先に同じ中身が既にあった時は何も動かして
 * いないので、ゴミ箱の項目を消さずに残す。素材が既に文書にあれば（Undo で戻っていた等）register-assets は二重に入れない。
 * ゴミ箱へ戻せなかった・戻さなかった時（使われている・巻き戻しの失敗）は、ファイルの在りかを言い、元の場所にあれば素材を載せる。
 */
export async function restoreSequenceAssetFromTrash(directory: string, sessions: SequenceService,
  input: { sessionId: string; expectedRevision: number; executionId: string; entryId: string }, signal?: AbortSignal) {
  editingDocument(directory, sessions, input.sessionId);
  const entry = listTrash(directory).find(item => item.id === input.entryId);
  if (!entry) throw new HttpError(404, 'ゴミ箱に見つかりません。一覧を読み直してください');
  const useOf = (assetId: string) => () => assetUseReason(directory, sessions, input.sessionId, assetId);
  const restored = isAssetTrashEntry(entry) ? await restoreAssetBundle(directory, entry, useOf(entry.assetId)) : await restoreLegacyMaterial(directory, entry, useOf);
  let state: ReturnType<SequenceService['execute']>;
  try {
    await verifiedSequenceAssetPath(directory, restored.asset, signal);
    state = sessions.execute(directory, { sessionId: input.sessionId, expectedRevision: input.expectedRevision, executionId: input.executionId,
      command: { type: 'register-assets', assets: [restored.asset] } });
  } catch (error) {
    throw await rollBack(directory, sessions, input.sessionId, restored, error);
  }
  // 文書へ入った後の片付け（戻し先に同じ中身があった時のゴミ箱の分）は、失敗しても復元の成功を失敗にしない。
  settle(restored);
  return { ...state, assetId: restored.asset.id };
}

/** 文書へ入れられなかった時の巻き戻し。巻き戻し自体が失敗しても元の理由を消さず、ファイルの在りかを併せて返す。 */
async function rollBack(directory: string, sessions: SequenceService, sessionId: string, restored: Restored, error: unknown): Promise<HttpError> {
  const reason = errorMessage(error);
  const status = error instanceof SequenceError ? sequenceErrorStatus(error) : error instanceof HttpError ? error.status : 422;
  const cause = error instanceof SequenceError ? { code: error.code, targets: error.targets } : {};
  const fail = (message: string, asset?: SequenceAsset) => new AssetRestoreError(status, message, { ...cause, ...(asset ? { asset } : {}) });
  // 「外した素材」から移せる、と案内するのは素材を載せる時だけ（文書に入っている素材は枠に出ない）。
  const retry = '素材欄の「外した素材」から、もう一度ゴミ箱へ移せます';
  let outcome: UndoOutcome;
  try {
    // 確認を待つ間に、別の画面や AI の取り消し・登録でこの素材が文書へ戻っていることがある（版が古くなってここへ来る）。
    // その時にゴミ箱へ戻すと、文書が使うファイルを取り除いてしまう。使われているか分からない時も、ファイルは動かさない側に倒す。
    outcome = await restored.undo(() => assetUseReason(directory, sessions, sessionId, restored.asset.id));
  } catch (undoError) {
    const left = restored.left();
    const asset = left.asset && !inEditingDocument(directory, sessions, sessionId, left.asset.id) ? left.asset : undefined;
    return fail(`「${restored.name}」を文書へ入れられず（${reason}）、ゴミ箱へ戻すこともできませんでした（${errorMessage(undoError)}）。${left.text}${asset ? retry : ''}`, asset);
  }
  if (outcome.state === 'in-use') {
    settle(restored);
    if (outcome.reason === 'editing') return fail(`「${restored.name}」は別の操作で案件に戻っていたため、ファイルはそのまま残しました（${reason}）`);
    const why = outcome.reason === 'saved' ? '保存済みの内容が使っているため' : '案件で使われているか確かめられないため';
    return fail(`「${restored.name}」は${why}、ファイルは元の場所に残しました（${reason}）。${retry}`, restored.asset);
  }
  if (outcome.state === 'untouched') return fail(`「${restored.name}」を文書へ入れられなかったため、ゴミ箱に残しています（${reason}）。もう一度「復元」を押してください`);
  return fail(`「${restored.name}」を文書へ入れられなかったため、ゴミ箱に戻しました（${reason}）。もう一度「復元」を押してください`);
}

/** 編集中の文書の素材一覧にあるか（確かめられなければ「無い」＝素材を載せる側。画面の枠は文書にある素材を出さない）。 */
function inEditingDocument(directory: string, sessions: SequenceService, sessionId: string, assetId: string): boolean {
  try { return sessions.inspect(directory, sessionId, true).document.assets.some(asset => asset.id === assetId); }
  catch { return false; }
}

/** いまの編集中の文書の素材一覧にあるか、保存済みの文書が使っているか。確かめられなければ unknown（使われているとみなす）。 */
function assetUseReason(directory: string, sessions: SequenceService, sessionId: string, assetId: string): UseReason | null {
  try {
    if (sessions.inspect(directory, sessionId, true).document.assets.some(asset => asset.id === assetId)) return 'editing';
    return savedReferenceCount(directory, assetId) > 0 ? 'saved' : null;
  } catch { return 'unknown'; }
}

/** 素材の組を戻す。戻した台帳が読めなければ組をゴミ箱へ戻して 422（壊れた台帳を素材の置き場に残すと、素材の一覧と取り込みが止まる）。 */
async function restoreAssetBundle(directory: string, entry: AssetTrashEntry, inUse: () => UseReason | null): Promise<Restored> {
  const link = isSequenceReferenceFile(entry.originalPath);
  if (link !== entry.link || (!link && !MANAGED_FILE.test(entry.originalPath))) throw new HttpError(409, 'ゴミ箱の記録が想定と違うため戻せません');
  const locked = <T>(body: () => T): Promise<T> => link ? withSequenceReferenceLock(directory, body) : Promise.resolve(body());
  const result = await locked(() => restoreAssetBundleFromTrash(directory, entry.id));
  // 戻し先に同じ中身が既にあった時は何も動かしていない。失敗してもゴミ箱の項目はそのまま残し、成功したらゴミ箱の分を片付ける。
  const undo = async (stillUsed: () => UseReason | null): Promise<UndoOutcome> => result.reused ? { state: 'untouched' } : locked((): UndoOutcome => {
    const reason = stillUsed();
    if (reason) return { state: 'in-use', reason };
    moveAssetBundleToTrash(directory, entry.originalPath, entry, { link });
    return { state: 'moved' };
  });
  const asset = await restoredAsset(directory, entry);
  if (!asset) {
    let outcome: UndoOutcome;
    try { outcome = await undo(inUse); }
    catch (undoError) {
      throw new HttpError(422, `「${entry.displayName}」の台帳を読めず、ゴミ箱へ戻すこともできませんでした（${errorMessage(undoError)}）。ファイルは ${entry.originalPath} にあります`);
    }
    if (outcome.state === 'in-use') throw new HttpError(409, `「${entry.displayName}」の台帳を読めませんが、案件で使われているため元の場所に残しました`);
    throw new HttpError(result.reused ? 409 : 422, result.reused ? `戻し先にある「${entry.displayName}」の台帳を読めないため、戻していません`
      : `「${entry.displayName}」の台帳を読めないため、戻せませんでした（ゴミ箱に残しています）`);
  }
  return { asset, name: entry.displayName, undo, done: () => { if (result.reused) emptyTrash(directory, entry.id); },
    left: () => fileExists(join(directory, asset.file)) ? { text: 'ファイルは元の場所にあります。', asset } : { text: 'ゴミ箱の一覧を読み直してください。' } };
}

/**
 * 旧画面で捨てた素材: public/ の元の場所へ戻し、取り込んで（効果音・BGM はその役割で）返す。文書へ入れられなければ public/ のファイルをゴミ箱へ入れ直す。
 * 取り込めなかった時も入れ直して 422（public/ にファイルだけ残って一覧から消える状態を作らない）。
 * 動画（kind video）の戻し先が本編動画のリンクなら断る（restoreFromTrash はリンクを外して videoLink.json を消すが、巻き戻しでは戻せない）。
 */
async function restoreLegacyMaterial(directory: string, entry: TrashEntry, useOf: (assetId: string) => () => UseReason | null): Promise<Restored> {
  const legacy = LEGACY_KINDS[entry.kind];
  if (!legacy) throw new HttpError(409, 'この項目は素材として戻せません');
  let destination: ReturnType<typeof lstatSync> | undefined;
  // 無い（ENOENT）だけを無いとする（読めない物を無いとみなすと、本編動画のリンクの検査を素通りする）。
  try { destination = lstatSync(join(directory, entry.originalPath)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; destination = undefined; }
  if (entry.kind === 'video' && destination?.isSymbolicLink())
    throw new HttpError(409, `「${entry.name}」の元の場所（${entry.originalPath}）は本編動画のリンクになっているため、ここからは戻せません（旧画面の本編動画のリンクには触れません）`);
  // 取り込みで新しく作った複製（.harness/assets の本体と台帳）を見分けるため、取り込む前の顔ぶれを控える。
  const before = new Set(managedNames(directory));
  const { restoredPath } = restoreFromTrash(directory, entry.id);
  let imported: SequenceAsset | undefined;
  const undo = async (stillUsed: () => UseReason | null): Promise<UndoOutcome> => {
    const reason = stillUsed();
    if (reason) return { state: 'in-use', reason };
    moveToTrash(directory, restoredPath, entry.kind);
    // この取り込みで作った複製は片付ける（取り込む前から同じ中身があった・文書が使っている時は残す＝上の stillUsed と before）。
    if (imported && !before.has(basename(imported.file))) removeManagedCopy(directory, imported);
    return { state: 'moved' };
  };
  /** 旧画面の元ファイル（public/…）と取り込んだ複製の在りか。複製が残っていれば枠へ載せる候補にする。 */
  const left = (): { text: string; asset?: SequenceAsset } => {
    const original = fileExists(join(directory, restoredPath)) ? `旧画面の元ファイルは ${restoredPath} にあります。` : '旧画面の元ファイルは元の場所にありません（ゴミ箱の一覧を読み直してください）。';
    if (!imported || !fileExists(join(directory, imported.file))) return { text: original };
    return { text: `${original}取り込んだ複製は ${imported.file} にあります。`, asset: imported };
  };
  try {
    imported = await importSequenceAsset(directory, join(directory, restoredPath), basename(restoredPath));
    imported = await withImportRole(directory, imported, legacy.role);
    return { asset: imported, name: entry.name, undo, done: () => undefined, left };
  } catch (error) {
    const reason = errorMessage(error);
    let outcome: UndoOutcome;
    try { outcome = await undo(imported ? useOf(imported.id) : () => null); }
    catch (undoError) {
      throw new HttpError(422, `「${entry.name}」は素材として取り込めず（${reason}）、ゴミ箱へ戻すこともできませんでした（${errorMessage(undoError)}）。${left().text}`);
    }
    if (outcome.state === 'in-use') throw new HttpError(422, `「${entry.name}」は素材として取り込めませんでした（${reason}）。案件で使われているため、ファイルは ${restoredPath} に残しました`);
    throw new HttpError(422, `「${entry.name}」は素材として取り込めなかったため、ゴミ箱に戻しました（${reason}）`);
  }
}

/**
 * .harness/assets の名前（無い＝ENOENT なら空）。ほかの読み取りの失敗は投げる: 空とみなすと、巻き戻しが取り込む前からあった
 * 管理素材を「この取り込みで作った複製」と取り違えて消す（呼び手は何も動かす前に読む）。
 */
function managedNames(directory: string): string[] {
  try { return readdirSync(join(directory, '.harness/assets')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
/** 取り込みで作った管理素材の複製を片付ける。台帳を先に消す（本体だけ残っても一覧には出ない。台帳だけ残ると一覧に出て開けない）。 */
function removeManagedCopy(directory: string, asset: SequenceAsset): void {
  if (!MANAGED_FILE.test(asset.file)) return;
  for (const path of [join(directory, asset.file) + '.json', join(directory, asset.file)]) {
    try { if (lstatSync(path).isFile()) rmSync(path, { force: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { console.warn(`[sme] 取り込んだ複製を片付けられませんでした: ${path}`, error); return; } }
  }
}

/**
 * 完全削除（entryId で 1 件、all で全件）。編集中の文書の素材一覧にある素材・保存済みの文書が使っている素材・
 * 版の履歴に残る版が使っている素材の分があれば、何も消さずに 409。旧画面で捨てた素材は元の場所で確かめる。
 */
export function purgeSequenceAssetTrash(directory: string, sessions: SequenceService, input: { sessionId: string; entryId?: string; all?: boolean }): { removed: number } {
  if ((input.entryId === undefined) === (input.all !== true)) throw new HttpError(400, 'entryId（1件削除）か all:true（全件削除）のどちらかを指定してください');
  const editing = editingDocument(directory, sessions, input.sessionId);
  // 版の履歴の確かめから削除までを、本体の保存の鍵の中で行う（間に別のサーバーが保存・記録した版の素材を消さない）。
  return withSaveLockForPurge(directory, stillHeld => {
    // 対象を決める一覧は、記録が読めなければ空とせず 503（「見つからない」と取り違えない）。
    const entries = listTrashForChange(directory);
    const targets = input.entryId === undefined ? entries : entries.filter(entry => entry.id === input.entryId);
    if (input.entryId !== undefined && !targets.length) throw new HttpError(404, 'ゴミ箱に見つかりません。一覧を読み直してください');
    assertTrashPurgeable(directory, targets, editing);
    assertSaveLockHeld(stillHeld);
    // 全件は確かめた項目だけを消す（確かめの後に別のサーバーがゴミ箱へ移した項目は確かめていないので残す）。
    return emptyTrash(directory, input.entryId, input.entryId === undefined ? { only: new Set(targets.map(entry => entry.id)) } : {});
  });
}
/**
 * 旧経路（/api/trash/empty）の案件のゴミ箱の完全削除。新しい編集画面の素材の組（kind 'asset'）の完全削除は、編集中・保存済みの文書と
 * 版の履歴が使っていないかを確かめる経路（purgeSequenceAssetTrash）だけが行う。ここでは素材の組は消さない。
 * 旧画面で捨てた素材（public/ の元ファイル）は、元の場所を編集中・保存済みの文書や版の履歴が使っていれば消さない。
 * 1 件なら断る（409）。全件なら、使われている旧画面の素材と素材の組を残して残りを消し、残した数（left）と、何をなぜ残したか（notice）を返す。
 * 確かめから削除までを、本体の保存の鍵の中で行う。
 */
export function purgeProjectTrashFromLegacyRoute(directory: string, editing: SequenceDocument | undefined, entryId: string | undefined): { removed: number; left?: number; notice?: string } {
  return withSaveLockForPurge(directory, stillHeld => {
    const entries = listTrashForChange(directory);
    if (entryId !== undefined) {
      const targets = entries.filter(item => item.id === entryId), bundle = targets.find(isAssetTrashEntry);
      if (bundle) throw new HttpError(409, `「${bundle.displayName}」は編集画面の素材のゴミ箱から完全に削除してください（使っている版や保存済みの内容を確かめてから消します）`);
      assertTrashPurgeable(directory, targets, editing);
      assertSaveLockHeld(stillHeld);
      return emptyTrash(directory, entryId, { keep: isAssetTrashEntry });
    }
    const legacy = entries.filter(item => !isAssetTrashEntry(item)), bundles = entries.filter(isAssetTrashEntry);
    const inDocument = documentUses(directory, legacy, editing);
    const inHistory = historyUses(directory, legacy.filter(item => !inDocument.includes(item)));
    const kept = new Set([...inDocument, ...inHistory.map(item => item.entry)].map(item => item.id));
    assertSaveLockHeld(stillHeld);
    // 確かめた（一覧で読んだ）項目だけを消す。確かめの後に別のサーバーがゴミ箱へ移した項目は残す。
    const result = emptyTrash(directory, undefined, { keep: item => isAssetTrashEntry(item) || kept.has(item.id), only: new Set(entries.map(item => item.id)) });
    const notice = [
      inDocument.length ? `${names(inDocument)}は編集中の内容または保存済みの内容で使われているため残しました。` : '',
      inHistory.length ? `${names(inHistory.map(item => item.entry))}は版の履歴（${historyLabel(inHistory)}）で使われているため残しました。` : '',
      bundles.length ? `編集画面の素材のゴミ箱にある素材 ${bundles.length} 件は残しました（編集画面の素材のゴミ箱から消せます）。` : '',
    ].join('');
    return notice ? { ...result, notice } : result;
  });
}
/**
 * 確かめの後・削除の直前に、本体の保存の鍵をまだ持っているかを見る。確かめが保存 1 回の上限を超えて鍵が回収されていたら、
 * 間に別のサーバーが保存・記録したかもしれないので、何も消さずに 409。
 */
function assertSaveLockHeld(stillHeld: () => boolean): void {
  if (!stillHeld()) throw new HttpError(409, '確かめている間に保存の鍵が外れたため、完全に削除するのをやめました。もう一度やり直してください');
}
/** 一覧・409 の文に出すゴミ箱の項目の名前。素材の組は素材名、旧画面のものはファイル名。 */
const trashName = (entry: TrashEntry) => isAssetTrashEntry(entry) ? entry.displayName : entry.name;
const names = (entries: readonly TrashEntry[]) => entries.map(entry => `「${trashName(entry)}」`).join('');
/**
 * 編集中の文書（開いていれば）・保存済みの文書が使っている項目。素材の組（kind 'asset'）は素材 ID で、旧画面で捨てた素材
 * （kind se/image/bgm/video の public/ の元ファイル）は元の場所（projectPathKey でそろえた形）で見る。保存の節目は保存の中で版に
 * 記録されるので、記録を待つ文書は無い（版の履歴は historyUses が見る）。
 */
function documentUses(directory: string, targets: readonly TrashEntry[], editing: SequenceDocument | undefined): TrashEntry[] {
  if (!targets.length) return [];
  const saved = savedForCheck(directory, '完全に削除する')?.document;
  const editingFiles = editing ? sequenceDocumentFiles(editing) : new Set<string>(), savedFiles = saved ? sequenceDocumentFiles(saved) : new Set<string>();
  return targets.filter(entry => isAssetTrashEntry(entry)
    ? editing?.assets.some(asset => asset.id === entry.assetId) || (saved ? sequenceAssetReferences(saved, entry.assetId).length > 0 : false)
    : editingFiles.has(projectPathKey(entry.originalPath)) || savedFiles.has(projectPathKey(entry.originalPath)));
}
/**
 * 完全削除・ゴミ箱へ移す時の確かめに使う保存済みの文書。無い（ENOENT）時だけ null。読み取りの失敗は 503、中身が不正なら 409 で、
 * 何もしない（「保存済みの文書なし」とみなすと、保存済みの文書だけが使う素材を消す・移す）。action は 409 の文に入れる操作名。
 */
function savedForCheck(directory: string, action: string) {
  try { return new SequenceStore(directory).loadForCheck(); }
  catch (error) {
    if (typeof (error as NodeJS.ErrnoException).code === 'string' && !(error instanceof SequenceError))
      throw new HttpError(503, '保存済みの内容を読み取れませんでした。ドライブの状態を確かめてから、もう一度やり直してください', { cause: error });
    throw new HttpError(409, `保存済みの内容を確かめられないため、${action}のをやめました。保存し直してから、もう一度やり直してください`, { cause: error });
  }
}
/** 版の履歴に残る版が使う項目と、その版（新しい順）。履歴を確かめられなければ 409（使っていないとみなして消さない）。 */
function historyUses(directory: string, targets: readonly TrashEntry[]): Array<{ entry: TrashEntry; versions: VersionEntry[] }> {
  if (!targets.length) return [];
  const bundles = targets.filter(isAssetTrashEntry), legacy = targets.filter(entry => !isAssetTrashEntry(entry));
  let history: ReturnType<typeof versionsReferencing>;
  try { history = versionsReferencing(directory, { assetIds: bundles.map(entry => entry.assetId), files: legacy.map(entry => entry.originalPath) }); }
  catch (error) { if (error instanceof VersionSnapshotReadError) throw new HttpError(409, error.message); throw error; }
  return targets.map(entry => ({ entry, versions: (isAssetTrashEntry(entry) ? history.assets.get(entry.assetId) : history.files.get(entry.originalPath)) ?? [] }))
    .filter(item => item.versions.length);
}
/** 文で版を指す言葉（最初の項目を使う版のうち最新の 1 つ、ほかの件数）。 */
function historyLabel(inHistory: ReadonlyArray<{ versions: VersionEntry[] }>): string {
  const first = inHistory[0]!, latest = first.versions[0]!;
  return `${versionName(latest)}${first.versions.length > 1 ? ` ほか ${first.versions.length - 1} 件` : ''}`;
}
/**
 * 完全削除してよいかの確かめ（満たさなければ何も消さずに 409）。編集中の文書（開いていれば）・保存済みの文書・版の履歴に残る版が
 * 使っていないかを見る（documentUses・historyUses）。版の控えは 1 つにつき 1 回だけ読む。名前の無い版は古い物から自然に消える。
 */
export function assertTrashPurgeable(directory: string, targets: readonly TrashEntry[], editing: SequenceDocument | undefined): void {
  const blocked = documentUses(directory, targets, editing);
  if (blocked.length) throw new HttpError(409, `${names(blocked)}は編集中の内容または保存済みの内容で使われているため、完全に削除できません。先に「復元」してください`);
  // 版の履歴に残る版が使う素材も消さない（消すと、その版に戻した時に素材が無い）。
  const inHistory = historyUses(directory, targets);
  if (inHistory.length) {
    throw new HttpError(409, `${names(inHistory.map(item => item.entry))}は版の履歴（${historyLabel(inHistory)}）で使われているため、完全に削除できません。ゴミ箱に残しておけば、その版に戻す時に使えます`);
  }
}
/** 文で版を指す言葉。名前があれば名前、無ければ記録の時刻。 */
const versionName = (version: VersionEntry) => version.label ? `「${version.label}」` : `${version.at.slice(0, 16).replace('T', ' ')} の版`;
