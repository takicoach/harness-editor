import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import { Icon } from '../Icon';
import { TrashConfirmDialog } from '../panels/TrashConfirmDialog';
import { useDialogEscape } from '../useDialogEscape';
import { useFocusTrap } from '../useFocusTrap';
import { assetUsage, assetUsageNotice } from './assetUsage';
import { listMaterialTrash, listRegisteredAssets, moveMaterialToTrash, purgeMaterialTrash, type MaterialTrashEntry } from './materialTrashApi';

/**
 * 新しい編集画面の素材のゴミ箱（設計 2026-10-15「素材のゴミ箱を新しい編集画面で従来通りに」）。旧画面と同じ運用:
 * 素材欄の行の「ゴミ箱へ移す」（確認つき・既定はキャンセル）→ 素材欄上部の「ゴミ箱」から「復元」「完全削除」「ゴミ箱を空にする」。
 * 移す時は先に「案件から外す」（remove-asset・通常の編集）を送り、続けてサーバーへ本体と台帳を移させる。
 * 戻す時はサーバーがファイルを戻して同じ要求で文書へ入れる（入れられなければファイルはゴミ箱に戻る）。戻した素材は素材欄でその行を選んで見せる。
 */

export const TRASHED_TOAST = '素材をゴミ箱へ移しました。素材欄の「ゴミ箱」から戻せます。';
export const RESTORED_TOAST = '素材を戻しました。';

const isLinked = (asset: SequenceAsset) => asset.file.startsWith('.harness/references/');
/** 「ゴミ箱へ移す」の確認文。リンク素材は、元のファイルには触れないことを足す。 */
export function materialTrashConfirmText(asset: SequenceAsset): string {
  return `${asset.name} をゴミ箱へ移します。素材欄の「ゴミ箱」から戻せます。${isLinked(asset) ? '元の動画・音声ファイルは消えません（リンクを外すだけです）。' : ''}`;
}
const errorText = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

export interface MaterialTrashOptions {
  projectId: string;
  /** 編集中の状態（画面の最新）。 */
  readCurrent(): { sessionId: string; document: SequenceDocument } | null;
  /** 描画中の文書の素材一覧（顔ぶれが変わったら「外した素材」の枠を取り直す）。 */
  documentAssets: readonly SequenceAsset[] | null;
  /** 「案件から外す」（remove-asset）を通常の編集として送る。 */
  removeFromDocument(assetId: string): Promise<boolean>;
  /** ゴミ箱から戻して文書へ入れる（サーバーの 1 回の要求。入れられなければファイルはゴミ箱に戻り、理由が返る）。 */
  restoreFromTrash(entryId: string): Promise<{ ok: true; assetId: string } | { ok: false; message: string }>;
  /** 素材欄でその素材のタブへ切り替えて行を選ぶ。 */
  reveal(assetId: string): void;
  notice(message: string): void;
  toast(message: string): void;
}

/**
 * 素材のゴミ箱の状態と操作。行・「外した素材」の枠のボタンと、素材欄上部の「ゴミ箱」ボタン・ダイアログを返す。
 * 「外した素材」の枠（unplaced）は、サーバーに登録済みで文書に入っていない素材（素材欄に出す種類＝描画部品を除く）から作る。
 * 画面の中では覚えないので、開き直しても同じ枠が出る。文書の素材の顔ぶれが変わった時とゴミ箱の操作の後に取り直す。
 */
export function useNativeMaterialTrash(options: MaterialTrashOptions) {
  const { projectId } = options, latest = useRef(options); latest.current = options;
  const [entries, setEntries] = useState<MaterialTrashEntry[] | null>(null), [listError, setListError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<SequenceAsset | null>(null), [moving, setMoving] = useState(false), [open, setOpen] = useState(false);
  const generation = useRef(0), registryGeneration = useRef(0);
  const [registry, setRegistry] = useState<SequenceAsset[] | null>(null);
  const refreshRegistry = useCallback(async () => {
    const mine = ++registryGeneration.current;
    // 枠は補助: 読めなければ前の一覧のまま（素材欄やゴミ箱の操作は止めない）。
    try { const list = await listRegisteredAssets(projectId); if (mine === registryGeneration.current) setRegistry(list); } catch { /* 前の一覧のまま */ }
  }, [projectId]);
  const assetKey = options.documentAssets ? options.documentAssets.map(asset => asset.id).sort().join('\n') : null;
  useEffect(() => { if (assetKey !== null) void refreshRegistry(); }, [assetKey, refreshRegistry]);
  const documentAssets = options.documentAssets;
  const unplaced = useMemo(() => registry && documentAssets
    ? registry.filter(asset => asset.kind !== 'component' && !documentAssets.some(item => item.id === asset.id)) : [], [registry, documentAssets]);
  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    try { const list = await listMaterialTrash(projectId); if (mine === generation.current) { setEntries(list); setListError(null); } }
    catch (error) { if (mine === generation.current) setListError(errorText(error, 'ゴミ箱を読み込めませんでした')); }
  }, [projectId]);
  useEffect(() => { setEntries(null); setListError(null); setConfirm(null); setOpen(false); setRegistry(null); void refresh();
    return () => { generation.current++; registryGeneration.current++; }; }, [refresh]);

  /** 行の「ゴミ箱へ移す」。使用中なら案内して止め、使っていなければ確認を開く。 */
  const request = (asset: SequenceAsset) => {
    const current = latest.current.readCurrent()?.document; if (!current) return;
    const usage = assetUsage(current, asset.id);
    if (usage.count > 0) { latest.current.notice(assetUsageNotice(usage)); return; }
    setConfirm(asset);
  };
  /** 案件から外した素材をゴミ箱へ移す（「外した素材」の枠の再試行も同じ）。 */
  const sending = useRef(new Set<string>());
  const sendToTrash = async (asset: SequenceAsset): Promise<boolean> => {
    // 同じ素材を続けて押しても送るのは 1 回（2 回目は「見つからない」の 409 になり、移せたのに失敗の案内が出る）。
    const current = latest.current.readCurrent(); if (!current || sending.current.has(asset.id)) return false;
    sending.current.add(asset.id);
    try { await moveMaterialToTrash(projectId, current.sessionId, asset.id); }
    catch (error) { latest.current.notice(errorText(error, 'ゴミ箱へ移せませんでした。')); return false; }
    finally { sending.current.delete(asset.id); void refresh(); void refreshRegistry(); }
    latest.current.toast(TRASHED_TOAST);
    return true;
  };
  const confirmTrash = async () => {
    const asset = confirm; if (!asset || moving) return;
    setMoving(true);
    try {
      if (!await latest.current.removeFromDocument(asset.id)) return;
      // 文書からは外れた。ゴミ箱への移動だけ失敗したら、素材は「外した素材」の枠（登録済みで文書に無い素材）に出て、そこから移し直せる。
      await sendToTrash(asset);
    } finally { setMoving(false); setConfirm(null); }
  };
  /** 「復元」。失敗したら項目はゴミ箱に残り（サーバーがファイルを戻す）、理由を一覧に出す。ファイルを元の場所に残した時は枠へ入れる。 */
  const restore = async (entryId: string) => {
    const result = await latest.current.restoreFromTrash(entryId);
    if (!result.ok) {
      // ファイルが元の場所に残った（ゴミ箱にも素材欄にも無い）素材は、登録済みの一覧を取り直すと「外した素材」の枠に出て、そこからもう一度ゴミ箱へ移せる。
      void refreshRegistry();
      throw new Error(result.message);
    }
    latest.current.reveal(result.assetId); latest.current.toast(RESTORED_TOAST);
  };
  const count = entries?.length ?? 0;
  // O11: trash の印＋件数だけ（名前と説明はツールチップ）。
  const button = <button type="button" className="btn-ghost native-material-trash-open" aria-label={`ゴミ箱（${count}件）`} data-tooltip={`ゴミ箱（${count}件）: 捨てた素材を戻す・完全に削除する`}
    onClick={() => setOpen(true)}><Icon name="trash" size={14} />{count > 0 && <span className="native-material-trash-count" aria-hidden="true">{count}</span>}</button>;
  const dialogs: ReactNode = <>
    {confirm && <TrashConfirmDialog name={confirm.name} usedCount={0} mode="trash" busy={moving} message={materialTrashConfirmText(confirm)}
      onConfirm={() => void confirmTrash()} onCancel={() => { if (!moving) setConfirm(null); }} />}
    {open && <NativeMaterialTrashDialog projectId={projectId} entries={entries} listError={listError} refresh={refresh}
      readSessionId={() => latest.current.readCurrent()?.sessionId ?? null} onRestore={restore} onClose={() => setOpen(false)} />}
  </>;
  return { count, request, sendToTrash, unplaced, button, dialogs };
}

/** 素材のゴミ箱の一覧（復元・完全削除・空にする）。完全削除と空にするは確認つき（既定はキャンセル）。 */
export function NativeMaterialTrashDialog({ projectId, entries, listError, refresh, readSessionId, onRestore, onClose }: {
  projectId: string; entries: MaterialTrashEntry[] | null; listError: string | null; refresh(): Promise<void>;
  readSessionId(): string | null; onRestore(entryId: string): Promise<void>; onClose(): void;
}) {
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, !purge);
  useDialogEscape(onClose, !pending && !purge);
  useEffect(() => { void refresh(); }, [refresh]);
  const act = (work: (sessionId: string) => Promise<void>) => {
    if (pending) return;
    const sessionId = readSessionId();
    if (!sessionId) { setError('編集データを読み込めていません。少し待ってからもう一度押してください'); return; }
    setPending(true); setError(null);
    void work(sessionId).catch(failure => setError(errorText(failure, '操作に失敗しました'))).finally(() => { setPending(false); void refresh(); });
  };
  const list = entries ?? [];
  return <div className="export-overlay" onClick={() => { if (!pending && !purge) onClose(); }}>
    <div ref={ref} className="export-dialog trash-dialog native-material-trash" role="dialog" aria-modal="true" aria-label="素材のゴミ箱" onClick={event => event.stopPropagation()}>
      <div className="export-head">素材のゴミ箱</div>
      <p className="native-subtle">戻した素材は、素材欄の元の種類の一覧に戻ります。</p>
      {(error ?? listError) && <p className="sme-error" role="alert">{error ?? listError}</p>}
      {entries !== null && list.length === 0 && <p className="trash-none">ゴミ箱は空です</p>}
      {list.length > 0 && <ul className="trash-list">{list.map(entry => <li key={entry.id} className="trash-item" aria-label={entry.name} data-entry-id={entry.id}>
        <span className="trash-name">{entry.name}</span>
        <span className="trash-kind">{entry.type}{entry.link ? '（リンク）' : ''}</span>
        <span className="trash-date">{new Date(entry.deletedAt).toLocaleString('ja-JP')}</span>
        <button type="button" className="trash-restore" disabled={pending} onClick={() => act(() => onRestore(entry.id))}>復元</button>
        <button type="button" className="trash-purge" disabled={pending} onClick={() => setPurge({ id: entry.id, name: entry.name })}>完全削除</button>
      </li>)}</ul>}
      <div className="export-actions">
        {list.length > 0 && <button type="button" className="trash-empty-all" disabled={pending} onClick={() => setPurge({ id: '*', name: 'ゴミ箱の中身すべて' })}>ゴミ箱を空にする</button>}
        {/* 開いた時のフォーカスは戻せない操作ではない「閉じる」へ（Enter の押し間違いで消さない）。 */}
        <button type="button" className="export-cancel" autoFocus disabled={pending} onClick={onClose}>閉じる</button>
      </div>
      {purge && <TrashConfirmDialog name={purge.name} usedCount={0} mode="purge" busy={pending}
        onConfirm={() => { const target = purge; setPurge(null); act(sessionId => purgeMaterialTrash(projectId, sessionId, target.id === '*' ? { all: true } : { entryId: target.id })); }}
        onCancel={() => setPurge(null)} />}
    </div>
  </div>;
}
