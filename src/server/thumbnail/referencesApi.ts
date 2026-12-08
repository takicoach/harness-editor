/** 画面の「参考画像」の受け口（計画 3）。数と容量・画像の受け取り（生の body）・Finder で開く。場所は常にサーバが決める。 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { HttpError, sendJson } from '../http';
import { addReference, REFERENCE_MAX_BYTES, referenceFolder, ReferenceError, referenceSummary, type ReferenceOrientation } from './references';

export interface ThumbnailReferencesDeps { root(): string; orientation(projectId: string): ReferenceOrientation; open(dir: string): void }
const PATH = '/api/ai/thumbnail-references';
const TOO_LARGE = '1 枚 20MB までです';
/** body を上限まで読む。上限を超えたら残りを読み捨てて null（途中で切ると送り手に接続の切断として届くので、最後まで受ける）。 */
async function readLimited(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []; let size = 0, over = false;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) { over = true; chunks.length = 0; continue; }
    if (!over) chunks.push(chunk);
  }
  return over ? null : Buffer.concat(chunks);
}

export async function handleThumbnailReferences(req: IncomingMessage, res: ServerResponse, url: URL, deps: ThumbnailReferencesDeps): Promise<boolean> {
  if (url.pathname !== PATH && url.pathname !== `${PATH}/open`) return false;
  const projectId = url.searchParams.get('id');
  if (!projectId) { sendJson(res, 400, { error: 'プロジェクトIDが必要です' }); return true; }
  let orientation: ReferenceOrientation;
  try { orientation = deps.orientation(projectId); } catch { sendJson(res, 404, { error: '案件が見つかりません' }); return true; }
  const root = deps.root();
  try {
    if (url.pathname === `${PATH}/open`) {
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'POST で呼んでください' }); return true; }
      const folder = referenceFolder(root, orientation, true);
      deps.open(folder);
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (req.method === 'GET') { sendJson(res, 200, referenceSummary(root, orientation)); return true; }
    if (req.method !== 'POST') { sendJson(res, 405, { error: 'GET か POST で呼んでください' }); return true; }
    const body = await readLimited(req, REFERENCE_MAX_BYTES);
    if (body === null) { sendJson(res, 413, { error: TOO_LARGE }); return true; }
    if (body.length === 0) { sendJson(res, 400, { error: '画像が空です' }); return true; }
    const work = await mkdtemp(join(tmpdir(), 'harness-thumbnail-reference-')), file = join(work, 'upload');
    try {
      await writeFile(file, body);
      const added = await addReference(root, orientation, file, url.searchParams.get('name') ?? '');
      sendJson(res, 200, { name: added.name, summary: referenceSummary(root, orientation) });
      return true;
    } finally { await rm(work, { recursive: true, force: true }); }
  } catch (error) {
    if (error instanceof ReferenceError) { sendJson(res, error.code === 'TOO_LARGE' ? 413 : 400, { error: error.message }); return true; }
    if (error instanceof HttpError) { sendJson(res, error.status, { error: error.message }); return true; }
    sendJson(res, 500, { error: '参考画像を入れられませんでした' });
    return true;
  }
}
