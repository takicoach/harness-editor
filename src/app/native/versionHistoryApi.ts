// 版の履歴（束 D2）の画面側の呼び出し。経路は src/server/sequence/versionsApi.ts。
import type { VersionChangeCounts } from '../../core/sequence/versionDiff';
import { nativeRequest, type NativeSession } from './api';

// 版の形はサーバーの目録の型をそのまま使う（種類の一覧を写さない）。
export type { VersionEntry, VersionKind } from '../../server/sequence/versions';
import type { VersionEntry } from '../../server/sequence/versions';
/** contentHash は比べた版の中身。開いた行の中身と違えば、比べている間に版が替わったので画面は捨てる。 */
export interface VersionComparison { counts: VersionChangeCounts; lines: string[]; contentHash: string }

export async function listVersions(projectId: string, signal?: AbortSignal): Promise<VersionEntry[]> {
  return (await nativeRequest<{ entries: VersionEntry[] }>(projectId, '/versions', undefined, signal)).entries;
}
export async function nameVersion(projectId: string, sessionId: string, label: string): Promise<VersionEntry[]> {
  return (await nativeRequest<{ entries: VersionEntry[] }>(projectId, '/versions/name', { sessionId, label })).entries;
}
export function compareVersion(projectId: string, sessionId: string, versionId: string, signal?: AbortSignal): Promise<VersionComparison> {
  return nativeRequest<VersionComparison>(projectId, '/versions/compare', { sessionId, versionId }, signal);
}
export function restoreVersion(projectId: string, body: { sessionId: string; expectedRevision: number; versionId: string; expectedContentHash: string }): Promise<NativeSession> {
  return nativeRequest<NativeSession>(projectId, '/versions/restore', body);
}
export function duplicateVersion(projectId: string, versionId: string, expectedContentHash: string): Promise<{ id: string }> {
  return nativeRequest<{ id: string }>(projectId, '/versions/duplicate', { versionId, expectedContentHash });
}
