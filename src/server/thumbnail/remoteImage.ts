/** 外の画像を安全に取る（計画 4）。決めたホストの https だけ・転送を追わない・大きさ・長辺・時間・取り直し。エラー文に URL を入れない。 */
import { imageSize } from '../imageSniff';

export type RemoteImageErrorCode = 'HOST' | 'REDIRECT' | 'STATUS' | 'TOO_LARGE' | 'NOT_IMAGE' | 'TOO_BIG_SIDE' | 'TIMEOUT' | 'NETWORK';
const MESSAGE: Readonly<Record<RemoteImageErrorCode, string>> = {
  HOST: '取りに行けない場所の画像です', REDIRECT: '画像の場所が転送されました（追いません）', STATUS: '画像を取れませんでした', TOO_LARGE: '画像が大きすぎます',
  NOT_IMAGE: '画像ではありませんでした', TOO_BIG_SIDE: '画像の縦横が大きすぎます', TIMEOUT: '画像の取得が時間切れになりました', NETWORK: '画像を取りに行けませんでした',
};
export class RemoteImageError extends Error {
  constructor(readonly code: RemoteImageErrorCode) { super(MESSAGE[code]); this.name = 'RemoteImageError'; }
}
const RETRYABLE: ReadonlySet<RemoteImageErrorCode> = new Set(['STATUS', 'TIMEOUT', 'NETWORK']);
export interface RemoteImageOptions { host: string; maxBytes: number; maxSide: number; timeoutMs: number; retries: number; signal?: AbortSignal; fetch?: typeof fetch }

async function once(url: URL, options: RemoteImageOptions): Promise<Buffer> {
  const timeout = AbortSignal.timeout(options.timeoutMs), signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try { response = await (options.fetch ?? fetch)(url, { redirect: 'manual', signal, headers: { accept: 'image/jpeg,image/png,image/webp' } }); }
  catch { throw new RemoteImageError(timeout.aborted ? 'TIMEOUT' : 'NETWORK'); }
  if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new RemoteImageError('REDIRECT'); }
  if (!response.ok) { await response.body?.cancel(); throw new RemoteImageError('STATUS'); }
  if (Number(response.headers.get('content-length') ?? 0) > options.maxBytes) { await response.body?.cancel(); throw new RemoteImageError('TOO_LARGE'); }
  const chunks: Buffer[] = []; let size = 0;
  try {
    for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      // 読み取り中は本体が読み手に掴まれていて cancel() できない。ここで投げれば for await が本体を閉じる。
      if (size > options.maxBytes) throw new RemoteImageError('TOO_LARGE');
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) { if (error instanceof RemoteImageError) throw error; throw new RemoteImageError(timeout.aborted ? 'TIMEOUT' : 'NETWORK'); }
  const body = Buffer.concat(chunks), size2 = imageSize(body.subarray(0, 65_536));
  if (!size2) throw new RemoteImageError('NOT_IMAGE');
  if (Math.max(size2.width, size2.height) > options.maxSide) throw new RemoteImageError('TOO_BIG_SIDE');
  return body;
}
export async function fetchRemoteImage(raw: string, options: RemoteImageOptions): Promise<Buffer> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new RemoteImageError('HOST'); }
  if (url.protocol !== 'https:' || url.hostname !== options.host || url.username || url.password || (url.port && url.port !== '443')) throw new RemoteImageError('HOST');
  for (let attempt = 0; ; attempt += 1) {
    try { return await once(url, options); }
    catch (error) {
      if (!(error instanceof RemoteImageError) || !RETRYABLE.has(error.code) || attempt >= options.retries || options.signal?.aborted) throw error;
    }
  }
}
/** 同時に limit 個まで動かす（結果は入力の順）。 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length); let next = 0;
  const worker = async () => { while (next < items.length) { const index = next++; try { results[index] = { status: 'fulfilled', value: await run(items[index]!) }; } catch (reason) { results[index] = { status: 'rejected', reason }; } } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
