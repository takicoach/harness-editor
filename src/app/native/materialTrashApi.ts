import { nativeRequest } from './api';
import type { SequenceAsset } from '../../core/sequence/model';

/** 素材のゴミ箱の 1 件（サーバーの listAssetTrash と同じ形）。 */
export interface MaterialTrashEntry { id: string; name: string; type: string; deletedAt: string; link: boolean }

function isEntry(value: unknown): value is MaterialTrashEntry {
  const v = value as Partial<MaterialTrashEntry> | null;
  return !!v && typeof v.id === 'string' && typeof v.name === 'string' && typeof v.type === 'string' && typeof v.deletedAt === 'string' && typeof v.link === 'boolean';
}

/** 案件のゴミ箱の一覧（新しい順）。形の合わない項目は出さない。 */
export async function listMaterialTrash(projectId: string, signal?: AbortSignal): Promise<MaterialTrashEntry[]> {
  const result = await nativeRequest<{ entries?: unknown }>(projectId, '/asset-trash', undefined, signal);
  return Array.isArray(result.entries) ? result.entries.filter(isEntry) : [];
}
/** 案件から外した素材をゴミ箱へ移す（サーバーは文書に入ったまま・保存済みの内容で使われている素材を 409 で断る）。 */
export async function moveMaterialToTrash(projectId: string, sessionId: string, assetId: string): Promise<void> {
  await nativeRequest(projectId, '/asset-trash', { sessionId, assetId });
}
/** 完全削除。1 件は entryId、全件は all:true を明示する（省略で全件にしない）。 */
export async function purgeMaterialTrash(projectId: string, sessionId: string, target: { entryId: string } | { all: true }): Promise<void> {
  await nativeRequest(projectId, '/asset-trash/purge', { sessionId, ...target });
}
/** サーバーに登録済みの素材（台帳にある全件。文書に入っているかは見ない）。「外した素材」の枠をここから作る。 */
export async function listRegisteredAssets(projectId: string, signal?: AbortSignal): Promise<SequenceAsset[]> {
  const result = await nativeRequest<{ assets?: unknown }>(projectId, '/assets', undefined, signal);
  return Array.isArray(result.assets) ? result.assets.filter((value): value is SequenceAsset => {
    const v = value as Partial<SequenceAsset> | null;
    return !!v && typeof v.id === 'string' && typeof v.kind === 'string' && typeof v.name === 'string' && typeof v.file === 'string';
  }) : [];
}
