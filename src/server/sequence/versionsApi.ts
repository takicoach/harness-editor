/**
 * 版の履歴（束 D2）の経路。`/api/sequence/versions…?id=<案件>`。
 *   GET  /versions            版の一覧（新しい順） {entries}
 *   POST /versions/name       名前を付けて残す {sessionId,label}
 *   POST /versions/compare    版と今の違い {sessionId,versionId} → 種類ごとの件数と言葉の一覧・比べた版の中身ハッシュ
 *   POST /versions/restore    この版に戻す {sessionId,expectedRevision,versionId,expectedContentHash} → 編集の状態（今を控えてから、普通の保存の経路で戻す）
 *   POST /versions/duplicate  別案として複製 {versionId,expectedContentHash} → {id}（新しい案件。画面が開く）
 * expectedContentHash は画面が見ている版の中身ハッシュ。手での自動保存は同じ版 ID のまま中身を更新するので、違えば 409（古い比較を見たまま新しい中身を戻さない）。
 * 失敗は呼び手（handleSequenceApi）の共通の形で返す。
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SequenceError } from '../../core/sequence/errors';
import { HttpError, sendJson } from '../http';
import { readJsonBody } from '../readBody';
import { id, integer, object } from './editRequest';
import { saveWithFormat3Copy } from './formatBackup';
import type { SequenceService } from './service';
import { sequenceContentHash } from './store';
import { assertVersionAssetsPresent, assertVersionReferenceTargetsPresent, compareWithVersion, listVersions, observeVersionAssets } from './versions';
import { duplicateVersionAsProject } from './versionsDuplicate';

const contentHash = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new HttpError(400, '版の中身ハッシュがありません。一覧を読み直してください');
  return value;
};

const ROUTES: Record<string, 'GET' | 'POST'> = {
  '/versions': 'GET', '/versions/name': 'POST', '/versions/compare': 'POST', '/versions/restore': 'POST', '/versions/duplicate': 'POST',
};

export async function handleVersionsApi(req: IncomingMessage, res: ServerResponse, route: string, root: string, directory: string,
  sessions: SequenceService, signal: AbortSignal): Promise<boolean> {
  if (route !== '/versions' && !route.startsWith('/versions/')) return false;
  const method = ROUTES[route];
  if (!method) throw new HttpError(404, '版の履歴の操作が見つかりません');
  if ((req.method ?? 'GET') !== method) throw new HttpError(405, `この操作は ${method} のみ対応します`);
  if (method === 'GET') { sendJson(res, 200, { entries: listVersions(directory) }); return true; }
  const body = object(await readJsonBody(req, 4096));
  if (route === '/versions/name') {
    if (typeof body.label !== 'string') throw new HttpError(400, '版の名前を入れてください');
    const entry = sessions.nameVersion(directory, id(body.sessionId), body.label);
    sendJson(res, 200, { entry, entries: listVersions(directory) });
  } else if (route === '/versions/compare') {
    const current = sessions.inspect(directory, id(body.sessionId)).document;
    const { counts, lines, contentHash: compared } = compareWithVersion(directory, id(body.versionId), current);
    sendJson(res, 200, { counts, lines, contentHash: compared });
  } else if (route === '/versions/restore') {
    const sessionId = id(body.sessionId);
    const request = { sessionId, expectedRevision: integer(body.expectedRevision), versionId: id(body.versionId), expectedContentHash: contentHash(body.expectedContentHash) };
    // 参照素材の参照先（外付けのことが多い）と素材の有無は、同期の beginRestore の前に締め切りつきの非同期で確かめる
    // （応答しないドライブでサーバーを止めない。応答しなければ 503）。素材は参照先を待った後に、問う素材だけを 1 回ずつ観測し、
    // 表ができてから beginRestore までの間に await を置かない（待つ間にゴミ箱へ移された素材を「ある」としない）。
    const { target, now } = sessions.restoreTarget(directory, request);
    const changed = sequenceContentHash(target) !== sequenceContentHash(now);
    let referenceMissing: unknown;
    try { await assertVersionReferenceTargetsPresent(directory, target, now); }
    catch (error) { if (!(error instanceof SequenceError) || error.code !== 'REVISION_CONFLICT') throw error; referenceMissing = error; }
    // 今と同じ中身なら戻しても何も変わらないので素材を確かめない。
    const present = changed ? await observeVersionAssets(directory, target, now) : undefined;
    // 素材（参照素材はリンク）の欠けを参照先の欠けより先に知らせる（別案の複製と同じ順）。リンクごとゴミ箱にある参照素材を
    // 「参照先が見つかりません」（ドライブの案内）ではなく、ゴミ箱から戻す案内で断る。
    if (referenceMissing) { if (present) assertVersionAssetsPresent(directory, target, now, present); throw referenceMissing; }
    const save = sessions.beginRestore(directory, request, present);
    if (!save) { sendJson(res, 200, sessions.inspect(directory, sessionId)); return true; }
    try { sendJson(res, 200, await saveWithFormat3Copy(sessions, directory, save)); }
    catch (error) { sessions.abandonRestore(directory, save); throw error; }
  } else {
    sendJson(res, 200, await duplicateVersionAsProject(root, directory, id(body.versionId), signal, contentHash(body.expectedContentHash), sessions.editingDocument(directory)));
  }
  return true;
}
