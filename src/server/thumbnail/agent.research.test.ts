import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SequenceDocument } from '../../core/sequence/model';
import { VIDEO_ASSET } from '../../core/thumbnail/fixtures';
import { resolveFfmpegBin, resolveFfprobeBin } from '../resolveFfmpeg';
import { SequenceStore } from '../sequence/store';
import { ThumbnailAgent } from './agent';
import { ThumbnailAiRequestStore } from './aiRequests';
import { addReference, referenceFolder, saveYoutubeImage } from './references';
import { RemoteImageError, type fetchRemoteImage } from './remoteImage';
import type { ResearchFind, ResearchQuery, ResearchSource, ResearchVideo } from './researchSource';
import { ThumbnailService } from './service';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const shrink = async (input: string, output: string) => { copyFileSync(input, output); };

let dirs: string[] = [];
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs = []; });

/** 横型（portrait を指定すれば縦型）の案件 p1（案が 1 つ）と、新しい案（または直す）の依頼を作る。案件置き場の根は root（一時フォルダ）。提供元は既定で 0 個（本物の提供元につながない）。 */
function setup(options: { shrink?: (input: string, output: string, signal: AbortSignal) => Promise<void>; kind?: 'new' | 'edit'; portrait?: boolean;
  sources?: () => Promise<ResearchSource[]>; fetchImage?: typeof fetchRemoteImage; researchTimeoutMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'thumb-agent-research-')); dirs.push(root);
  const service = new ThumbnailService(), agent = new ThumbnailAgent({ root: () => root, service, shrink: options.shrink, sources: options.sources ?? (async () => []),
    fetchImage: options.fetchImage, researchTimeoutMs: options.researchTimeoutMs });
  const directory = join(root, 'p1'); mkdirSync(directory);
  const video: SequenceDocument = { schemaVersion: 2, id: 'p1', name: 'p1', revision: 0, fps: { num: 30, den: 1 }, resolution: options.portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }, sequenceEndFrame: 30,
    background: '#000000', assets: [VIDEO_ASSET], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } };
  new SequenceStore(directory).save({ expectedSavedRevision: null, executionId: 'v', document: video });
  service.create(directory, 'c-p1');
  const pageId = service.open(directory).document.pages[0]!.id;
  const kind = options.kind ?? 'new';
  const { requestId } = agent.begin({ projectId: 'p1', kind, ...(kind === 'edit' ? { pageId } : {}) });
  return { root, agent, requestId, projectDir: realpathSync(directory) };
}

describe('harness-editor thumbnail research（計画 3）', () => {
  it('向きの置き場の画像を新しい順に最大 20 枚、見る用の写しの path で返し、依頼を「競合を調べています」にする', async () => {
    const { root, agent, requestId, projectDir } = setup({ shrink });
    for (let n = 1; n <= 22; n += 1) {
      const temp = join(root, `t${n}`); writeFileSync(temp, PNG);
      const added = await addReference(root, 'landscape', temp, `競合${n}.png`);
      utimesSync(added.path, new Date(Date.UTC(2026, 9, 1, 0, n)), new Date(Date.UTC(2026, 9, 1, 0, n)));
    }
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(result).toMatchObject({ orientation: 'landscape', folderName: '横型', total: 22, message: null });
    expect(result.images).toHaveLength(20);
    expect(result.images[0]).toMatchObject({ refId: 'r1', name: '競合22.png', source: 'user' });
    expect(result.images[0]!.path).toBe(join(projectDir, '.harness', 'cache', 'thumbnail-ai', `${requestId}-ref-1-1.jpg`));
    expect(existsSync(result.images[0]!.path)).toBe(true);
    expect(result.images.some(image => image.path.startsWith(referenceFolder(root, 'landscape')))).toBe(false);
    expect(result.rules).toContain('型だけ');
    expect(agent.find('p1', requestId)).toMatchObject({ phase: 'researching', research: { orientation: 'landscape', calls: 1, saved: 0 } });
    expect(agent.find('p1', requestId)!.research!.images).toHaveLength(20);
  });
  it('置き場が空なら、エラーにせず「参考の画像を入れてください」と調べずに作るかを聞く案内を返す', async () => {
    const { agent, requestId } = setup({ shrink });
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(result.images).toEqual([]);
    expect(result.message).toContain('参考の画像を入れてください（Finder で開く）');
    expect(result.message).toContain('調べずに作るか');
  });
  it('1 つの依頼で 3 回まで。直す依頼では使えない', async () => {
    const { agent, requestId } = setup({ shrink });
    for (let n = 0; n < 3; n += 1) await agent.research({ projectId: 'p1', requestId });
    await expect(agent.research({ projectId: 'p1', requestId })).rejects.toMatchObject({ code: 'RESEARCH_LIMIT' });
    const edit = setup({ shrink, kind: 'edit' });
    await expect(edit.agent.research({ projectId: 'p1', requestId: edit.requestId })).rejects.toMatchObject({ code: 'OUT_OF_REQUEST' });
    expect(() => edit.agent.saveResearch({ projectId: 'p1', requestId: edit.requestId, theme: 't', analysis: 'x' })).toThrow(expect.objectContaining({ code: 'OUT_OF_REQUEST' }));
  });
  it('並列に呼んでも 3 回で止まり、縮小の待ちの間も回数は確保済み。返した path は呼び出しごとに別で、後から書き直されない', async () => {
    const slow = async (input: string, output: string) => { await new Promise(done => setTimeout(done, 50)); copyFileSync(input, output); };
    const { root, agent, requestId } = setup({ shrink: slow });
    const temp = join(root, 't'); writeFileSync(temp, PNG); await addReference(root, 'landscape', temp, 'a.png');
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => agent.research({ projectId: 'p1', requestId })));
    const ok = results.filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof agent.research>>> => item.status === 'fulfilled');
    const refused = results.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
    expect(ok).toHaveLength(3);
    expect(refused).toHaveLength(3);
    for (const item of refused) expect(item.reason).toMatchObject({ code: 'RESEARCH_LIMIT' });
    expect(agent.find('p1', requestId)!.research).toMatchObject({ calls: 3, saved: 0, images: ['a.png'] });
    const paths = ok.map(item => item.value.images[0]!.path);
    expect(new Set(paths).size).toBe(3);
    for (const path of paths) expect(existsSync(path)).toBe(true);
  });
  it('確定した依頼では、調べるのも分析の保存も断る', async () => {
    const { root, agent, requestId, projectDir } = setup({ shrink });
    const temp = join(root, 't'); writeFileSync(temp, PNG); await addReference(root, 'landscape', temp, 'a.png');
    await agent.research({ projectId: 'p1', requestId });
    new ThumbnailAiRequestStore(projectDir).update(requestId, current => ({ ...current, apply: { operationId: 'op-1', requestHash: 'h', status: 'saved', pageId: 'p', appliedRevision: 1, savedRevision: 1, message: null, evacuatedFile: null, at: new Date().toISOString() } }));
    await expect(agent.research({ projectId: 'p1', requestId })).rejects.toMatchObject({ code: 'ALREADY_APPLIED' });
    expect(() => agent.saveResearch({ projectId: 'p1', requestId, theme: '飛距離', analysis: '## 型 1' })).toThrow(expect.objectContaining({ code: 'ALREADY_APPLIED' }));
    expect(agent.find('p1', requestId)!.research).toMatchObject({ calls: 1, saved: 0 });
  });
  it('分析は調べた後にだけ保存でき、見出しにテーマ・向き・調べた画像を書く。harness-editor thumbnail read が 14 日以内の分析を返す', async () => {
    const { root, agent, requestId } = setup({ shrink });
    expect(() => agent.saveResearch({ projectId: 'p1', requestId, theme: '飛距離', analysis: '## 型 1' })).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    const temp = join(root, 't'); writeFileSync(temp, PNG); await addReference(root, 'landscape', temp, 'a.png');
    await agent.research({ projectId: 'p1', requestId });
    const { path } = agent.saveResearch({ projectId: 'p1', requestId, theme: '飛距離', analysis: '## 型 1\n人物は右' });
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('- テーマ: 飛距離');
    expect(text).toContain('- 調べた画像: a.png');
    expect(text).toContain('- 取得の条件: 横型の置き場・新しい順に最大 20 枚');
    // 調べた日時はファイル名の日付と同じくこの Mac の時刻で（世界標準時の Z 付きにしない）。
    expect(text).toMatch(/^- 調べた日時: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m);
    const read = agent.read({ projectId: 'p1', requestId });
    expect(read.references).toMatchObject({ orientation: 'landscape', folderName: '横型', count: 1 });
    expect(read.references.analyses[0]).toMatchObject({ path, theme: '飛距離', ageDays: 0 });
  });
  it('分析は 1 つの依頼で 3 件まで・20000 字まで', async () => {
    const { agent, requestId } = setup({ shrink });
    await agent.research({ projectId: 'p1', requestId });
    expect(() => agent.saveResearch({ projectId: 'p1', requestId, theme: 't', analysis: 'x'.repeat(20_001) })).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    for (let n = 0; n < 3; n += 1) agent.saveResearch({ projectId: 'p1', requestId, theme: `t${n}`, analysis: 'x' });
    expect(() => agent.saveResearch({ projectId: 'p1', requestId, theme: 't4', analysis: 'x' })).toThrow(expect.objectContaining({ code: 'RESEARCH_LIMIT' }));
  });
  it('調べた画像の path を確定の画像に入れても断られる（競合の画像を案に置けない）', async () => {
    const { root, agent, requestId } = setup({ shrink });
    const temp = join(root, 't'); writeFileSync(temp, PNG); await addReference(root, 'landscape', temp, 'a.png');
    const { images } = await agent.research({ projectId: 'p1', requestId });
    const read = agent.read({ projectId: 'p1', requestId });
    expect(() => agent.apply({ projectId: 'p1', requestId, operationId: 'op-1', baseRevision: read.document.revision,
      ops: [{ type: 'add-layer', pageId: 'new', layer: { id: 'x', content: { kind: 'image', assetId: images[0]!.path } } }] })).toThrow(expect.objectContaining({ code: 'OUT_OF_REQUEST' }));
  });
  it.skipIf(!resolveFfmpegBin().ok || !resolveFfprobeBin().ok)('既定の縮小は長辺 1280 の JPEG にする', async () => {
    const { root, agent, requestId } = setup({});
    const big = join(root, 'big.png');
    execFileSync((resolveFfmpegBin() as { bin: string }).bin, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=2400x1350', '-frames:v', '1', big]);
    await addReference(root, 'landscape', big, 'big.png');
    const { images } = await agent.research({ projectId: 'p1', requestId });
    const head = readFileSync(images[0]!.path).subarray(0, 3);
    expect([...head]).toEqual([0xff, 0xd8, 0xff]);
    const probe = execFileSync((resolveFfprobeBin() as { bin: string }).bin, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', images[0]!.path], { encoding: 'utf8' }).trim();
    expect(probe).toBe('1280,720');
  });
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
/** 動画の ID は置き場の名前になるので、実物と同じく 6 字以上の形にする（v00001）。 */
const videoId = (n: number, prefix = 'v') => `${prefix}${String(n).padStart(5, '0')}`;
const video = (n: number, patch: Partial<ResearchVideo> = {}): ResearchVideo => ({ videoId: videoId(n), title: `動画${n}`, channelId: n === 1 ? 'own-ch' : `ch${n}`, channelTitle: `チャンネル${n}`,
  views: 1000 * n, efficiency: n * 10, publishedAt: '2026-10-01T00:00:00Z', isShort: false, thumbnailUrl: `https://i.ytimg.com/vi/${videoId(n)}/hqdefault.jpg`, ...patch });
/** 偽の提供元。find は vi.fn（呼ばれた引数を確かめる）。 */
const fakeSource = (result: ResearchFind | (() => Promise<ResearchFind>), extra: Record<string, unknown> = {}) => {
  const find = vi.fn(async (_query: ResearchQuery, _signal: AbortSignal): Promise<ResearchFind> => (typeof result === 'function' ? result() : result));
  return { source: { id: 'fake', label: '偽の提供元', imageHost: 'i.ytimg.com', find, ...extra } as ResearchSource, find };
};
const okFind = (videos: ResearchVideo[], ownChannelId: string | null = 'own-ch'): ResearchFind => ({ ok: true, videos, ownChannelId });
const fakeFetch = (fail: string[] = []) => vi.fn(async (url: string) => { if (fail.some(id => url.includes(`/${id}/`))) throw new Error('取れません'); return JPEG; }) as unknown as typeof fetchRemoteImage & ReturnType<typeof vi.fn>;
const userImages = async (root: string, orientation: 'landscape' | 'portrait', count: number) => {
  for (let n = 1; n <= count; n += 1) {
    const temp = join(root, `u${n}`); writeFileSync(temp, PNG);
    const added = await addReference(root, orientation, temp, `置き場${n}.png`);
    utimesSync(added.path, new Date(Date.UTC(2026, 9, 1, 0, n)), new Date(Date.UTC(2026, 9, 1, 0, n)));
  }
};

describe('harness-editor thumbnail research（計画 4: 調べ物の提供元の合流）', () => {
  it('1. 横型: find を 直近 90 日・ショートを除く・効率 20 以上・50 件で呼び、効率の高い順に 20 件まで youtube の画像（題名・チャンネル・再生数・効率・own）＋置き場の画像を返す', async () => {
    const { source, find } = fakeSource(okFind([...Array.from({ length: 22 }, (_v, index) => video(index + 1, index === 0 ? { efficiency: 999 } : {})), video(30, { isShort: true, efficiency: 5000 })]));
    const fetchImage = fakeFetch(), { root, agent, requestId, projectDir } = setup({ shrink, sources: async () => [source], fetchImage });
    await userImages(root, 'landscape', 2);
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith({ days: 90, limit: 50, minEfficiency: 20, excludeShorts: true }, expect.any(AbortSignal));
    expect(result.youtube).toEqual({ used: true, reason: null, message: null });
    expect(result.message).toBeNull();
    const youtube = result.images.filter(image => image.source === 'youtube'), user = result.images.filter(image => image.source === 'user');
    expect(youtube).toHaveLength(20);
    expect(user.map(image => image.name)).toEqual(['置き場2.png', '置き場1.png']);
    expect(result.images.map(image => image.source)).toEqual([...Array(20).fill('youtube'), 'user', 'user']);
    expect(youtube[0]).toMatchObject({ refId: 'r1', name: 'YouTube: 動画1（チャンネル1）', source: 'youtube', title: '動画1', channel: 'チャンネル1', views: 1000, efficiency: 999, short: false, own: true, publishedAt: '2026-10-01T00:00:00Z' });
    expect(youtube[1]).toMatchObject({ title: '動画22', efficiency: 220, own: false });
    expect(youtube.filter(image => image.source === 'youtube' && image.own)).toHaveLength(1);
    expect(youtube.some(image => image.source === 'youtube' && (image.short || image.title === '動画30'))).toBe(false);
    expect(youtube.map(image => image.source === 'youtube' && image.efficiency)).toEqual([...youtube.map(image => image.source === 'youtube' && image.efficiency)].sort((a, b) => Number(b) - Number(a)));
    for (const image of result.images) {
      expect(image.path).toMatch(new RegExp(`${requestId}-ref-1-\\d+\\.jpg$`));
      expect(image.path.startsWith(join(projectDir, '.harness', 'cache', 'thumbnail-ai'))).toBe(true);
      expect(existsSync(image.path)).toBe(true);
    }
    expect(fetchImage).toHaveBeenCalledTimes(20);
    expect(fetchImage).toHaveBeenCalledWith('https://i.ytimg.com/vi/v00001/maxresdefault.jpg', expect.objectContaining({ host: 'i.ytimg.com', maxBytes: 2 * 1024 * 1024, maxSide: 4000, timeoutMs: 10_000, retries: 1 }));
    expect(existsSync(join(referenceFolder(root, 'youtube'), 'v00001.jpg'))).toBe(true);
    expect(existsSync(join(referenceFolder(root, 'youtube'), 'v00001.json'))).toBe(true);
    for (const skipped of ['v00002', 'v00003', 'v00030']) expect(existsSync(join(referenceFolder(root, 'youtube'), `${skipped}.jpg`))).toBe(false);
    expect(agent.find('p1', requestId)!.research!.images).toHaveLength(22);
  });
  it('2. 同じ動画は 2 回目の research で取り直さない。取れなかった画像は飛ばして続ける', async () => {
    const { source } = fakeSource(okFind([video(1), video(2), video(3)]));
    const fetchImage = fakeFetch(), { agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage });
    const first = await agent.research({ projectId: 'p1', requestId });
    expect(first.images).toHaveLength(3);
    expect(fetchImage).toHaveBeenCalledTimes(3);
    const second = await agent.research({ projectId: 'p1', requestId });
    expect(second.images).toHaveLength(3);
    expect(fetchImage).toHaveBeenCalledTimes(3);
    const broken = fakeFetch(['v00003']), other = setup({ shrink, sources: async () => [source], fetchImage: broken });
    const result = await other.agent.research({ projectId: 'p1', requestId: other.requestId });
    expect(result.images.map(image => image.source === 'youtube' && image.title)).toEqual(['動画2', '動画1']);
    expect(result.youtube).toEqual({ used: true, reason: null, message: null });
  });
  it('3. 縦型: 置き場の画像（新しい順）＋ショートだけ（効率の高い順に最大 10 件）。find は excludeShorts: false で呼ばれる', async () => {
    const shorts = Array.from({ length: 12 }, (_v, index) => video(index + 1, { isShort: true, videoId: videoId(index + 1, 's'), thumbnailUrl: `https://i.ytimg.com/vi/${videoId(index + 1, 's')}/hqdefault.jpg` }));
    const { source, find } = fakeSource(okFind([...shorts, video(40), video(41, { efficiency: 9999 })]));
    const { root, agent, requestId } = setup({ shrink, portrait: true, sources: async () => [source], fetchImage: fakeFetch() });
    await userImages(root, 'portrait', 2);
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(find).toHaveBeenCalledWith({ days: 90, limit: 50, minEfficiency: 20, excludeShorts: false }, expect.any(AbortSignal));
    expect(result.orientation).toBe('portrait');
    expect(result.images.map(image => image.source)).toEqual(['user', 'user', ...Array(10).fill('youtube')]);
    expect(result.images.slice(0, 2).map(image => image.name)).toEqual(['置き場2.png', '置き場1.png']);
    const youtube = result.images.slice(2);
    expect(youtube.every(image => image.source === 'youtube' && image.short)).toBe(true);
    expect(youtube.map(image => image.source === 'youtube' && image.title)).toEqual(Array.from({ length: 10 }, (_v, index) => `動画${12 - index}`));
    expect(result.youtube).toEqual({ used: true, reason: null, message: null });
  });
  it('4. 提供元が bad-key を返したら、youtube: { used: false, reason, message } で置き場の画像だけを返す（エラーにしない）', async () => {
    const { source } = fakeSource({ ok: false, reason: 'bad-key', message: '合言葉が違います。入れ直してください。今回は置き場の画像だけで続けます' });
    const fetchImage = fakeFetch(), { root, agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage });
    await userImages(root, 'landscape', 2);
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(result.youtube).toEqual({ used: false, reason: 'bad-key', message: '合言葉が違います。入れ直してください。今回は置き場の画像だけで続けます' });
    expect(result.images.map(image => image.source)).toEqual(['user', 'user']);
    expect(result.message).toBeNull();
    expect(fetchImage).not.toHaveBeenCalled();
  });
  it('4b. 候補が 0 件なら no-candidates と競合チャンネルの保存の案内。置き場も空なら置き場の案内の message', async () => {
    const { source } = fakeSource(okFind([]));
    const { agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage: fakeFetch() });
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(result.youtube).toMatchObject({ used: false, reason: 'no-candidates' });
    expect(result.youtube!.message).toContain('偽の提供元で競合チャンネルを保存');
    expect(result.youtube!.message).toContain('置き場の画像だけで続けます');
    expect(result.images).toEqual([]);
    expect(result.message).toContain('参考の画像を入れてください（Finder で開く）');
  });
  it('5. 提供元の find が throw、または時間を超える時は reason: unreachable。置き場の画像だけで続ける', async () => {
    const thrown = fakeSource(async () => { throw new Error('boom'); });
    const slow = fakeSource(() => new Promise<ResearchFind>(() => undefined));
    const a = setup({ shrink, sources: async () => [thrown.source], fetchImage: fakeFetch() });
    await userImages(a.root, 'landscape', 1);
    const first = await a.agent.research({ projectId: 'p1', requestId: a.requestId });
    expect(first.youtube).toMatchObject({ used: false, reason: 'unreachable' });
    expect(first.youtube!.message).toContain('偽の提供元につながりませんでした');
    expect(first.youtube!.message).not.toContain('boom');
    expect(first.images.map(image => image.source)).toEqual(['user']);
    const b = setup({ shrink, sources: async () => [slow.source], fetchImage: fakeFetch(), researchTimeoutMs: 40 });
    await userImages(b.root, 'landscape', 1);
    const second = await b.agent.research({ projectId: 'p1', requestId: b.requestId });
    expect(second.youtube).toMatchObject({ used: false, reason: 'unreachable' });
    expect(second.images.map(image => image.source)).toEqual(['user']);
    expect(slow.find).toHaveBeenCalledTimes(1);
  });
  it('6. 提供元が 0 個の時は youtube: null で、計画 3 と同じ結果', async () => {
    const { root, agent, requestId } = setup({ shrink });
    await userImages(root, 'landscape', 2);
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(result.youtube).toBeNull();
    expect(result.images.map(image => image.source)).toEqual(['user', 'user']);
    expect(result.message).toBeNull();
    expect(agent.find('p1', requestId)!.research).not.toHaveProperty('youtubeUsed', true);
  });
  it('7. 道具の返事・依頼の記録・保存した分析・案件の中のどのファイルにも、提供元の内部の値は出ない', async () => {
    const secret = 'k-secret-xyz';
    const { source } = fakeSource(okFind([video(1), video(2)]), { apiKey: secret, headers: { 'x-api-key': secret } });
    const down = fakeSource({ ok: false, reason: 'unreachable', message: '偽の提供元につながりませんでした' }, { apiKey: secret });
    for (const picked of [source, down.source]) {
      const { root, agent, requestId, projectDir } = setup({ shrink, sources: async () => [picked], fetchImage: fakeFetch() });
      await userImages(root, 'landscape', 1);
      const result = await agent.research({ projectId: 'p1', requestId });
      const saved = agent.saveResearch({ projectId: 'p1', requestId, theme: '飛距離', analysis: '## 型 1' });
      const texts = [JSON.stringify(result), JSON.stringify(agent.find('p1', requestId)), JSON.stringify(agent.read({ projectId: 'p1', requestId })), readFileSync(saved.path, 'utf8')];
      for (const text of texts) expect(text).not.toContain(secret);
      const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
      for (const file of [...walk(projectDir), ...walk(join(root, '.harness'))]) expect(readFileSync(file).includes(secret)).toBe(false);
    }
  });
  it('8. 分析の見出しの「取得の条件」に YouTube の条件が入り、「調べた画像」に YouTube の題名とチャンネルが入る', async () => {
    const { source } = fakeSource(okFind([video(1), video(2)]));
    const { root, agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage: fakeFetch() });
    await userImages(root, 'landscape', 1);
    await agent.research({ projectId: 'p1', requestId });
    const text = readFileSync(agent.saveResearch({ projectId: 'p1', requestId, theme: '飛距離', analysis: '## 型 1' }).path, 'utf8');
    expect(text).toContain('- 取得の条件: YouTube の伸びた動画（直近 90 日・ショートを除く・効率の上位 20 件）＋横型の置き場・新しい順に最大 20 枚');
    expect(text).toContain('YouTube: 動画2（チャンネル2）');
    expect(text).toContain('YouTube: 動画1（チャンネル1）');
    expect(text).toContain('置き場1.png');
    const shorts = fakeSource(okFind([video(1, { isShort: true })])), tate = setup({ shrink, portrait: true, sources: async () => [shorts.source], fetchImage: fakeFetch() });
    await tate.agent.research({ projectId: 'p1', requestId: tate.requestId });
    const tateText = readFileSync(tate.agent.saveResearch({ projectId: 'p1', requestId: tate.requestId, theme: 't', analysis: 'x' }).path, 'utf8');
    expect(tateText).toContain('- 取得の条件: YouTube の伸びた動画（直近 90 日・ショートの効率の上位 10 件）＋縦型の置き場・新しい順に最大 20 枚');
    const none = setup({ shrink, sources: async () => [fakeSource({ ok: false, reason: 'not-configured', message: 'm' }).source] });
    await none.agent.research({ projectId: 'p1', requestId: none.requestId });
    expect(readFileSync(none.agent.saveResearch({ projectId: 'p1', requestId: none.requestId, theme: 't', analysis: 'x' }).path, 'utf8')).toContain('- 取得の条件: 横型の置き場・新しい順に最大 20 枚');
  });
  it('9. 提供元の thumbnail が hqdefault（上下に黒帯）でも、黒帯の無い maxresdefault → hq720 → mqdefault の順に試し、無い時（404）だけ次へ落とす。通信の失敗では落とさない', async () => {
    const outcome = (url: string): Buffer | RemoteImageError | null => {
      if (url.includes('/v00001/')) return url.endsWith('/maxresdefault.jpg') ? new RemoteImageError('STATUS') : Buffer.concat([JPEG, Buffer.from('hq720')]);
      if (url.includes('/v00002/')) return url.endsWith('/mqdefault.jpg') ? Buffer.concat([JPEG, Buffer.from('mq')]) : new RemoteImageError('STATUS');
      if (url.includes('/v00003/')) return new RemoteImageError('TIMEOUT');
      return null;
    };
    const fetchImage = vi.fn(async (url: string) => { const result = outcome(url); if (result instanceof Error) throw result; return result ?? Buffer.concat([JPEG, Buffer.from('maxres')]); }) as unknown as typeof fetchRemoteImage & ReturnType<typeof vi.fn>;
    const foreign = video(5, { thumbnailUrl: 'https://i.ytimg.com/vi/other0000/hqdefault.jpg' }); // 動画の ID が違う URL は書き換えない
    const { source } = fakeSource(okFind([video(1), video(2), video(3), video(4), foreign]));
    const { root, agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage });
    const result = await agent.research({ projectId: 'p1', requestId });
    const urls = fetchImage.mock.calls.map(call => String(call[0]));
    expect(urls.filter(url => url.includes('/v00001/'))).toEqual(['https://i.ytimg.com/vi/v00001/maxresdefault.jpg', 'https://i.ytimg.com/vi/v00001/hq720.jpg']);
    expect(urls.filter(url => url.includes('/v00002/'))).toEqual(['https://i.ytimg.com/vi/v00002/maxresdefault.jpg', 'https://i.ytimg.com/vi/v00002/hq720.jpg', 'https://i.ytimg.com/vi/v00002/mqdefault.jpg']);
    expect(urls.filter(url => url.includes('/v00003/'))).toEqual(['https://i.ytimg.com/vi/v00003/maxresdefault.jpg']);
    expect(urls.filter(url => url.includes('/v00004/'))).toEqual(['https://i.ytimg.com/vi/v00004/maxresdefault.jpg']);
    expect(urls.filter(url => url.includes('/other0000/'))).toEqual(['https://i.ytimg.com/vi/other0000/hqdefault.jpg']);
    expect(urls.some(url => url.endsWith('/hqdefault.jpg') && url.includes('/v0000'))).toBe(false);
    for (const url of urls) expect(url.startsWith('https://i.ytimg.com/')).toBe(true);
    const folder = referenceFolder(root, 'youtube');
    expect(readFileSync(join(folder, 'v00001.jpg')).toString('latin1')).toContain('hq720');
    expect(readFileSync(join(folder, 'v00002.jpg')).toString('latin1')).toContain('mq');
    expect(existsSync(join(folder, 'v00003.jpg'))).toBe(false);
    expect(result.images.map(image => image.source === 'youtube' && image.title).sort()).toEqual(['動画1', '動画2', '動画4', '動画5'].sort());
  });
  it('10. 取得済みの古い画像を今回も使う時、上限（200 枚）を超えた片付けで消えて結果から落ちない。古い順に消えるのは今回使わない物', async () => {
    const { source } = fakeSource(okFind([video(1), video(2)]));
    const fetchImage = fakeFetch(), { root, agent, requestId } = setup({ shrink, sources: async () => [source], fetchImage });
    const meta = (id: string) => ({ videoId: id, title: id, channelTitle: 'c', publishedAt: '2026-10-01T00:00:00Z' });
    const touch = (id: string, seconds: number) => { const path = saveYoutubeImage(root, meta(id), JPEG), at = new Date(Date.UTC(2021, 0, 1, 0, 0, seconds)); utimesSync(path, at, at); utimesSync(path.replace(/\.jpg$/, '.json'), at, at); };
    touch(videoId(1), 0); // 今回も使う、いちばん古い取得済みの画像
    for (let n = 1; n <= 199; n += 1) touch(`old${String(n).padStart(5, '0')}`, n);
    const result = await agent.research({ projectId: 'p1', requestId });
    expect(fetchImage).toHaveBeenCalledTimes(1); // 動画 2 だけ取る（動画 1 は取得済み）
    expect(result.images.map(image => image.source === 'youtube' && image.title).sort()).toEqual(['動画1', '動画2']);
    expect(result.youtube).toEqual({ used: true, reason: null, message: null });
    const folder = referenceFolder(root, 'youtube');
    expect(existsSync(join(folder, `${videoId(1)}.jpg`))).toBe(true);
    expect(existsSync(join(folder, 'old00001.jpg'))).toBe(false);
    expect(existsSync(join(folder, 'old00001.json'))).toBe(false);
    expect(existsSync(join(folder, 'old00002.jpg'))).toBe(true);
    expect(readdirSync(folder).filter(name => name.endsWith('.jpg'))).toHaveLength(200);
  });
});
