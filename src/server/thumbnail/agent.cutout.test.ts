import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SequenceAsset, SequenceDocument } from '../../core/sequence/model';
import type { ThumbnailDocument } from '../../core/thumbnail/model';
import { VIDEO_ASSET } from '../../core/thumbnail/fixtures';
import { SequenceStore } from '../sequence/store';
import { ThumbnailAgent, ThumbnailAgentError } from './agent';
import { NEW_PAGE } from './aiCommand';
import { ThumbnailAiRequestStore } from './aiRequests';
import { cutoutUnavailableMessage, type CutoutReady, type CutoutRunResult, type ThumbnailCutoutTool } from './cutoutTool';
import { ThumbnailService } from './service';

let root = '';
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = ''; });
const CUT_ASSET: SequenceAsset = { id: 'img-cut-1', kind: 'image', name: '切り抜き.png', file: `.harness/assets/${'c'.repeat(64)}.png`, fingerprint: 'c'.repeat(64), streams: [] };
const BOUNDS = { x: 700, y: 120, width: 420, height: 900 };
const READY: CutoutReady = { available: true, bin: '/fake/harness-cutout' };
const OLD_MAC: CutoutReady = { available: false, reason: 'old-macos', message: cutoutUnavailableMessage('old-macos') };
const FOUND: CutoutRunResult = { ok: true, people: 1, width: 1920, height: 1080, bounds: BOUNDS };
const ORIGIN = 'http://127.0.0.1:1';

/** 偽の描画（コマは `${format}-${i}` の中身）・偽の切り抜き・偽の取り込みで、案が 1 つの案件 a を作る。 */
function setup(ready: CutoutReady = READY, result: CutoutRunResult = FOUND) {
  root = mkdtempSync(join(tmpdir(), 'thumb-agent-cutout-'));
  const render = {
    page: vi.fn(async ({ document }: { document: ThumbnailDocument }) => ({ bytes: Buffer.from(`png-${document.revision}`), width: 1280, height: 720 })),
    frames: vi.fn(async ({ times, format }: { times: readonly unknown[]; format?: 'jpeg' | 'png' }) => ({ images: times.map((_t, i) => Buffer.from(`${format ?? 'jpeg'}-${i}`)), width: 1920, height: 1080 })),
  };
  const run = vi.fn<ThumbnailCutoutTool['run']>(async ({ input, output, compare }) => {
    expect(readFileSync(input, 'utf8')).toBe('png-0');
    if (result.ok) { writeFileSync(output, 'cut-png'); writeFileSync(compare, 'compare-jpg'); }
    return result;
  });
  const cutoutTool: ThumbnailCutoutTool = { availability: () => ready.available ? { available: true, bin: ready.bin } : ready, ensure: async () => ready, run };
  const importImage = vi.fn(async (_directory: string, file: string, name: string) => { expect(readFileSync(file, 'utf8')).toBe('cut-png'); return { ...CUT_ASSET, name }; });
  const service = new ThumbnailService(), agent = new ThumbnailAgent({ root: () => root, service, render, cutoutTool, importImage });
  const directory = join(root, 'a'); mkdirSync(directory);
  const video: SequenceDocument = { schemaVersion: 2, id: 'a', name: 'a', revision: 0, fps: { num: 30, den: 1 }, resolution: { width: 1920, height: 1080 }, sequenceEndFrame: 30,
    background: '#000000', assets: [VIDEO_ASSET], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } };
  new SequenceStore(directory).save({ expectedSavedRevision: null, executionId: 'v', document: video });
  service.create(directory, 'c-a');
  return { agent, service, directory, render, run, importImage };
}
const code = async (run: () => Promise<unknown>) => { try { await run(); } catch (error) { return error instanceof ThumbnailAgentError ? error.code : 'OTHER'; } return 'NONE'; };
/** 失敗するはずの呼び出しの ThumbnailAgentError を返す（成功したら試験を落とす）。 */
const failure = async (run: () => Promise<unknown>): Promise<ThumbnailAgentError> => {
  try { await run(); } catch (error) { if (error instanceof ThumbnailAgentError) return error; throw error; }
  throw new Error('失敗するはずの呼び出しが成功しました');
};
const at = (requestId: string, seconds: number) => ({ projectId: 'a', requestId, assetId: VIDEO_ASSET.id, seconds });

describe('ThumbnailAgent.cutout（偽の実行ファイル）', () => {
  it('frameId のコマを原本の大きさの PNG で撮って切り抜き、素材に入れて c1・場所・見比べ・人物の範囲を返す。依頼の記録に残る', async () => {
    const { agent, directory, render, importImage } = setup(), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    const { frames: [frame] } = await agent.frames({ projectId: 'a', requestId, assetId: VIDEO_ASSET.id, seconds: [1] }, ORIGIN);
    const result = await agent.cutout({ projectId: 'a', requestId, frameId: frame!.frameId }, ORIGIN);
    expect(render.frames.mock.calls.at(-1)![0]).toMatchObject({ longSide: 1920, format: 'png', times: [{ num: 61, den: 60 }] });
    expect(result).toMatchObject({ cutoutId: 'c1', width: 1920, height: 1080, bounds: BOUNDS, people: 1 });
    expect(result.path).toBe(join(realpathSync(directory), CUT_ASSET.file));
    expect(result.comparePath.startsWith(join(realpathSync(directory), '.harness', 'cache', 'thumbnail-ai'))).toBe(true);
    expect(readFileSync(result.comparePath, 'utf8')).toBe('compare-jpg');
    expect(importImage.mock.calls[0]![2]).toBe('切り抜き clip 1.0秒.png');
    expect(new ThumbnailAiRequestStore(directory).get(requestId)!.cutouts).toMatchObject([{ cutoutId: 'c1', asset: { id: CUT_ASSET.id } }]);
    expect(agent.read({ projectId: 'a', requestId }).request.cutouts).toMatchObject([{ cutoutId: 'c1', comparePath: result.comparePath, bounds: BOUNDS }]);
  });
  it('assetId と秒からも切り抜ける。frameId と両方・どちらも無い・知らないコマ ID は撮らずに断る', async () => {
    const { agent, render } = setup(), { requestId } = agent.begin({ projectId: 'a', kind: 'new' });
    expect((await agent.cutout(at(requestId, 2), ORIGIN)).cutoutId).toBe('c1');
    const shots = render.frames.mock.calls.length;
    expect(await code(() => agent.cutout({ ...at(requestId, 1), frameId: 'f1' }, ORIGIN))).toBe('INVALID_INPUT');
    expect(await code(() => agent.cutout({ projectId: 'a', requestId }, ORIGIN))).toBe('INVALID_INPUT');
    expect(await code(() => agent.cutout({ projectId: 'a', requestId, frameId: 'f99' }, ORIGIN))).toBe('NOT_FOUND');
    expect(render.frames.mock.calls.length).toBe(shots);
  });
  it('確定で { kind: "image", cutoutId } を使え、素材の登録はサーバが付ける', async () => {
    const { agent, service, directory } = setup(), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    const { cutoutId } = await agent.cutout(at(requestId, 1), ORIGIN);
    const result = agent.apply({ projectId: 'a', requestId, operationId: 'op-1', baseRevision: agent.read({ projectId: 'a', requestId }).document.revision,
      ops: [{ type: 'add-layer', pageId: NEW_PAGE, layer: { id: 'person', content: { kind: 'image', cutoutId } } }] });
    expect(result.status).toBe('saved');
    const document = service.open(directory).document;
    expect(document.pages.find(page => page.id === result.pageId)!.layers[0]!.content).toEqual({ kind: 'image', assetId: CUT_ASSET.id, role: 'element' });
    expect(document.assets.some(asset => asset.id === CUT_ASSET.id)).toBe(true);
  });
  it('切り抜き「なし」の依頼は OUT_OF_REQUEST、4 回目は CUTOUT_LIMIT、確定の後は ALREADY_APPLIED（どれも撮らない）', async () => {
    const { agent, render } = setup();
    const no = agent.begin({ projectId: 'a', kind: 'new', cutout: 'no' }).requestId;
    expect(await code(() => agent.cutout(at(no, 1), ORIGIN))).toBe('OUT_OF_REQUEST');
    const yes = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' }).requestId;
    for (const seconds of [1, 1.5, 2]) await agent.cutout(at(yes, seconds), ORIGIN);
    const shots = render.frames.mock.calls.length;
    expect(await code(() => agent.cutout(at(yes, 2.5), ORIGIN))).toBe('CUTOUT_LIMIT');
    agent.apply({ projectId: 'a', requestId: yes, operationId: 'op-1', baseRevision: agent.read({ projectId: 'a', requestId: yes }).document.revision,
      ops: [{ type: 'add-layer', pageId: NEW_PAGE, layer: { id: 'p', content: { kind: 'image', cutoutId: 'c1' } } }] });
    expect(await code(() => agent.cutout(at(yes, 2.5), ORIGIN))).toBe('ALREADY_APPLIED');
    expect(render.frames.mock.calls.length).toBe(shots);
  });
  it('人物が見つからない時は NO_PERSON で、素材にも記録にも増えない', async () => {
    const { agent, directory, importImage } = setup(READY, { ok: false, code: 'NO_PERSON', message: '人物が見つかりません' });
    const { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    expect(await code(() => agent.cutout(at(requestId, 1), ORIGIN))).toBe('NO_PERSON');
    expect(importImage).not.toHaveBeenCalled();
    expect(new ThumbnailAiRequestStore(directory).get(requestId)!.cutouts ?? []).toEqual([]);
  });
  it('同時に何本呼んでも 1 依頼の切り抜きは 3 回まで。残りは CUTOUT_LIMIT で、撮らず、素材にも記録にも増えない', async () => {
    const { agent, directory, render, importImage } = setup(), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    const results = await Promise.allSettled([1, 1.5, 2, 2.5, 3, 3.5].map(seconds => agent.cutout(at(requestId, seconds), ORIGIN)));
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(3);
    expect(rejected.map(result => (result.reason as ThumbnailAgentError).code)).toEqual(['CUTOUT_LIMIT', 'CUTOUT_LIMIT', 'CUTOUT_LIMIT']);
    expect(render.frames).toHaveBeenCalledTimes(3);
    expect(importImage).toHaveBeenCalledTimes(3);
    const saved = new ThumbnailAiRequestStore(directory).get(requestId)!;
    expect(saved.cutouts).toHaveLength(3);
    expect(new Set(saved.cutouts!.map(item => item.cutoutId))).toEqual(new Set(['c1', 'c2', 'c3']));
  });
  it('人物が見つからない・切り抜けない回も数え、3 回で CUTOUT_LIMIT。撮り直しを続けられない（案内は「あり」なら聞いて待つ）', async () => {
    const { agent, render } = setup(READY, { ok: false, code: 'NO_PERSON', message: '人物が見つかりません' }), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push(await code(() => agent.cutout(at(requestId, 1 + i / 2), ORIGIN)));
    expect(codes).toEqual(['NO_PERSON', 'NO_PERSON', 'NO_PERSON', 'CUTOUT_LIMIT', 'CUTOUT_LIMIT', 'CUTOUT_LIMIT']);
    expect(render.frames).toHaveBeenCalledTimes(3);
    const error = await failure(() => agent.cutout(at(requestId, 4), ORIGIN));
    expect(error.recovery).toContain('利用者に理由を伝えて進め方を聞き、答えを待って');
    expect(error.recovery).not.toContain('request.cutouts');
  });
  it('人物が見つからない時に並列で呼んでも、撮るのは 3 回まで', async () => {
    const { agent, render } = setup(READY, { ok: false, code: 'NO_PERSON', message: '人物が見つかりません' }), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_v, i) => agent.cutout(at(requestId, 1 + i / 4), ORIGIN)));
    const codes = results.map(result => result.status === 'rejected' ? (result.reason as ThumbnailAgentError).code : 'OK');
    expect(codes.filter(item => item === 'NO_PERSON')).toHaveLength(3);
    expect(codes.filter(item => item === 'CUTOUT_LIMIT')).toHaveLength(7);
    expect(render.frames).toHaveBeenCalledTimes(3);
  });
  it('切り抜けなかった時（見つからない・実行の失敗・素材に入れられない）の案内は、「あり」の依頼なら黙って切り抜きなしにせず、利用者に聞いて答えを待つ', async () => {
    const asks = ['黙って切り抜きなしにせず', '利用者に理由を伝えて進め方を聞き、答えを待って'];
    const fails: Array<[string, CutoutRunResult]> = [['NO_PERSON', { ok: false, code: 'NO_PERSON', message: '人物が見つかりません' }],
      ['CUTOUT_FAILED', { ok: false, code: 'FAILED', message: '切り抜けませんでした（x）' }], ['CUTOUT_FAILED', { ok: false, code: 'BAD_INPUT', message: '画像を読めませんでした' }]];
    for (const [expected, result] of fails) {
      const { agent } = setup(READY, result), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
      const error = await failure(() => agent.cutout(at(requestId, 1), ORIGIN));
      expect(error.code).toBe(expected);
      for (const ask of asks) expect(error.recovery).toContain(ask);
      expect(error.recovery.startsWith('別のコマで試すか、切り抜かずに作ってください')).toBe(false);
    }
    const { agent, importImage } = setup(), { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' });
    importImage.mockRejectedValueOnce(new Error('disk full'));
    const error = await failure(() => agent.cutout(at(requestId, 1), ORIGIN));
    expect(error.code).toBe('CUTOUT_FAILED');
    for (const ask of asks) expect(error.recovery).toContain(ask);
  });
  it('使えない環境: 切り抜きは CUTOUT_UNAVAILABLE で撮らない。「あり」の依頼は始められず、「AI に任せる」は始められる。read は使えないと理由を返す', async () => {
    const { agent, render } = setup(OLD_MAC), message = 'この Mac では切り抜けません（macOS 14 以降が必要です）';
    expect(() => agent.begin({ projectId: 'a', kind: 'new', cutout: 'yes' })).toThrow(message);
    const { requestId } = agent.begin({ projectId: 'a', kind: 'new', cutout: 'auto' });
    expect(agent.read({ projectId: 'a', requestId }).cutoutTool).toEqual({ available: false, message });
    expect(await code(() => agent.cutout(at(requestId, 1), ORIGIN))).toBe('CUTOUT_UNAVAILABLE');
    expect(render.frames).not.toHaveBeenCalled();
  });
});
