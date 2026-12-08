// acceptance.e2e.test.ts と同じ受け入れを、実物のサーバーの harness-editor コマンドの受け口（/api/cli）で見る。
// 合言葉は AI タブの端末を開いた時にだけ作られる。そこで偽の AI（試験の一時フォルダに書く小さなスクリプト）を端末で起こし、
// 端末に渡された HARNESS_EDITOR_TOKEN を一時ファイルへ書かせて読む（偽の AI の差し替えは VITEST 中だけ効く: aiToolBin.ts）。
// 書き込みの命令は依頼の番号（--request）の案件しか通さないので、AI タブを開いた画面を「講義（スライド）」にして端末へ 1 行送り、
// 本物の Claude の送信のフックの代わりに、偽の AI が受け取った合言葉で UserPromptSubmit の知らせを送って依頼の番号を作る（2026-11-17・設計 3.1）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startEditorServer } from '../../../scripts/native-render-capture';
import { SLIDES_OUTLINE_SCHEMA } from '../../core/slides/contract';
import { pageFit } from '../../core/slides/fit';
import { pageBody, scriptText } from '../../core/slides/fixtures';
import { SLIDE_LAYOUT_IDS, type SlideDocument, type SlideLayoutId } from '../../core/slides/model';
import { SLIDE_THEMES } from '../../core/slides/themes';
import { CLI_TOKEN_HEADER } from '../cli/api';
import { resolveFfmpegBin } from '../resolveFfmpeg';
import { resolveNativeChromiumBin } from '../resolveNativeChromium';
import { SequenceStore } from '../sequence/store';
import type { SlidesExportStatus } from './exports';
import { createSlidesProject } from './projects';

const available = resolveNativeChromiumBin().ok && resolveFfmpegBin().ok;
if (!available && process.env.HARNESS_REQUIRE_CAPTURE_E2E === '1') throw new Error('スライドの受け入れの通しに Chromium と FFmpeg が必要です');
type Json = { [key: string]: any };
type State = { sessionId: string; document: SlideDocument; savedRevision: number };
const layoutOf = (key: string): SlideLayoutId => SLIDE_LAYOUT_IDS[(Number(key.slice(1)) - 1) % 6]!;
const KEYS = Array.from({ length: 15 }, (_, i) => `s${i + 1}`);
/** 端末で起こす偽の AI。合言葉を自分の隣のファイルへ書き、終わらずに待つ。 */
const FAKE_AI = `import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'cli-token.txt'), process.env.HARNESS_EDITOR_TOKEN ?? '');
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'hook.json'), JSON.stringify({ url: process.env.SME_AI_HOOK_URL, token: process.env.SME_AI_HOOK_TOKEN }));
process.stdout.write('FAKE-AI READY\\r\\n');
process.stdin.on('data', data => process.stdout.write(data));
setInterval(() => {}, 1 << 30);
`;
let root = '', fakeDir = '', token = '', requestNumber = '', server: Awaited<ReturnType<typeof startEditorServer>> | undefined;
const waitFor = async (what: string, check: () => boolean | Promise<boolean>, ms = 20_000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 200)); }
  throw new Error(`${what} が ${ms / 1000} 秒以内に起きませんでした`);
};
/** 端末へ 1 行送る（画面の端末と同じ /api/pty の WebSocket）。送信の瞬間の主画面が依頼時点になる。 */
async function typeInTerminal(origin: string, line: string): Promise<void> {
  const ptyToken = (await (await fetch(`${origin}/api/pty/token`)).json() as { token: string }).token;
  const socket = new WebSocket(`${origin.replace('http', 'ws')}/api/pty`, { origin });
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('open', () => socket.send(JSON.stringify({ type: 'auth', token: ptyToken })));
    socket.on('message', raw => {
      if (JSON.parse(String(raw)).type !== 'auth-ok') return;
      socket.send(JSON.stringify({ type: 'input', data: `${line}\r` }));
      resolve();
    });
  });
  socket.close();
}
beforeAll(async () => {
  if (!available) return;
  root = mkdtempSync(join(tmpdir(), 'slides-accept-cli-')); createSlidesProject(root, '講義');
  const video = join(root, 'video-case'); mkdirSync(video);
  new SequenceStore(video).save({ expectedSavedRevision: null, executionId: 'v', document: { schemaVersion: 2, id: 'video', name: '動画', revision: 0, fps: { num: 30, den: 1 },
    resolution: { width: 1920, height: 1080 }, sequenceEndFrame: 30, background: '#000000', assets: [], tracks: [], clips: [], transitions: [], transcripts: [], ducking: { enabled: false, strength: 'mid' } } });
  fakeDir = mkdtempSync(join(tmpdir(), 'slides-accept-cli-ai-'));
  writeFileSync(join(fakeDir, 'fake-ai.mjs'), FAKE_AI);
  // 子のサーバーは起動の時の環境を写すので、起動の間だけ偽の AI を指す。
  const savedBin = process.env.SME_CLAUDE_BIN;
  process.env.SME_CLAUDE_BIN = join(fakeDir, 'fake-ai.mjs');
  try { server = await startEditorServer(process.cwd(), root); } finally {
    if (savedBin === undefined) delete process.env.SME_CLAUDE_BIN; else process.env.SME_CLAUDE_BIN = savedBin;
  }
  const screen = { projectId: '講義', projectName: '講義', mode: 'slides', target: null, playheadSec: null, selection: [], materials: '' };
  const ensured = await fetch(`${server.origin}/api/pty/ensure`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'claude', focus: { pageId: 'page-accept-cli', seq: 1, screen } }) });
  if (!ensured.ok) throw new Error(`AI タブの端末を開けません: ${ensured.status} ${await ensured.text()}`);
  const tokenFile = join(fakeDir, 'cli-token.txt');
  await waitFor('偽の AI の起動', () => existsSync(tokenFile) && readFileSync(tokenFile, 'utf8').length === 64);
  token = readFileSync(tokenFile, 'utf8');
  await typeInTerminal(server.origin, 'スライドを作って');
  await waitFor('依頼時点の記録', async () => ((await (await fetch(`${server!.origin}/api/ai/focus`)).json()) as Json).request?.projectId === '講義');
  // 送信のフック（印の無い入力）の代わり。エディターが「講義」の依頼を作り、番号を文脈で返す。
  const hook = JSON.parse(readFileSync(join(fakeDir, 'hook.json'), 'utf8')) as { url: string; token: string };
  const submitted = await (await fetch(hook.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sme-ai-hook-token': hook.token },
    body: JSON.stringify({ event: 'UserPromptSubmit', payload: {}, pasted: false }) })).json() as { context?: string };
  requestNumber = /依頼番号: (r-[0-9a-f]{8})/.exec(submitted.context ?? '')?.[1] ?? '';
  if (!requestNumber) throw new Error(`依頼の番号が返りません: ${JSON.stringify(submitted)}`);
}, 180_000);
afterAll(async () => { await server?.stop(); for (const dir of [root, fakeDir]) if (dir) rmSync(dir, { recursive: true, force: true }); });

async function http<T>(route: string, body?: unknown, expected = 200): Promise<T> {
  const response = await fetch(`${server!.origin}/api/slides${route}${route.includes('?') ? '&' : '?'}id=${encodeURIComponent('講義')}`,
    body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await response.json();
  if (response.status !== expected) throw new Error(`${route}: ${response.status} ${JSON.stringify(json)}`);
  return json as T;
}
/** harness-editor コマンドと同じ要求。数の引数は文字で送る。AI と同じく、依頼の番号を付けて送る（照合しない命令では捨てられる）。 */
async function cli(path: string, args: Record<string, unknown>, input?: unknown): Promise<{ status: number; json: Json }> {
  const withRequest = { request: requestNumber, ...args };
  const response = await fetch(`${server!.origin}/api/cli/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', [CLI_TOKEN_HEADER]: token },
    body: JSON.stringify({ args: Object.fromEntries(Object.entries(withRequest).map(([key, value]) => [key, typeof value === 'number' ? String(value) : value])), ...(input === undefined ? {} : { input }) }) });
  return { status: response.status, json: await response.json() as Json };
}
async function target() {
  const read = (await cli('slides/read', { projectId: '講義' })).json;
  return { projectId: '講義', documentId: read.documentId as string, sessionId: read.sessionId as string, expectedRevision: read.revision as number };
}
/** 人の操作（画面と同じ /command → /save）。 */
async function human(command: unknown): Promise<State> {
  let state = await http<State>('/session', {});
  state = await http<State>('/command', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: crypto.randomUUID(), command });
  return http<State>('/save', { sessionId: state.sessionId, expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision, executionId: crypto.randomUUID() });
}
const slot = (document: SlideDocument, key: string, name: string) => {
  const page = document.pages.find(item => item.outlineKey === key)!;
  return { page, layer: page.layers.find(layer => page.bindings[layer.id]?.slot === name)! };
};

describe.skipIf(!available)('スライド 段階 1 の受け入れ（画面なしの通し・harness-editor コマンド）', () => {
  let runId = '';
  it('[0] 合言葉なしの命令は断る', async () => {
    const response = await fetch(`${server!.origin}/api/cli/slides/read`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(401);
  });
  it('[1] 不正な構成案は命令と貼り付けの両方で拒否し、文書が変わらない', async () => {
    await human({ type: 'set-script', text: scriptText(45) });
    const t = await target(), before = (await http<State>('/session', {})).document;
    const bad = { schema: SLIDES_OUTLINE_SCHEMA, glossary: [], pages: [{ key: 's1', layout: 'cover', title: '表紙', sourceParagraphIds: ['p1', 'p99'] }] };
    // 経路の印は、MCP を消す段まで 'mcp' のまま渡す（commands.ts）。
    expect((await cli('slides/apply-outline', { ...t, operationId: 'bad-cli' }, bad)).json).toMatchObject({ status: 'rejected', route: 'mcp' });
    expect(await http<Json>('/apply', { ...t, kind: 'outline', operationId: 'bad-paste', payload: bad })).toMatchObject({ status: 'rejected', route: 'paste' });
    expect((await http<State>('/session', {})).document).toEqual(before);
  });
  it('[2] 段落 45 を数ページずつ作り、再送・中止・再開しても二重にならず、全段落がどれか 1 ページに入る', async () => {
    const outline = { schema: SLIDES_OUTLINE_SCHEMA, glossary: [{ term: 'グリップ', note: 'カタカナで書く' }],
      pages: KEYS.map((key, index) => ({ key, layout: layoutOf(key), title: `ページ ${index + 1}`, sourceParagraphIds: [1, 2, 3].map(n => `p${index * 3 + n}`) })) };
    const applied = (await cli('slides/apply-outline', { ...await target(), operationId: 'outline', model: 'acceptance' }, outline)).json;
    runId = applied.runId;
    await human({ type: 'confirm-outline' });
    const chunk = (from: number) => KEYS.slice(from, from + 6).map(key => pageBody(key, layoutOf(key)));
    const t = await target(), first = (await cli('slides/apply-pages', { ...t, operationId: 'c0', runId }, chunk(0))).json;
    expect((await cli('slides/apply-pages', { ...t, operationId: 'c0', runId }, chunk(0))).json).toMatchObject({ replayed: true, revision: first.revision });
    expect((await cli('slides/cancel', { ...await target(), operationId: 'stop', runId })).status).toBe(200);
    await human({ type: 'resume-generation', runId });
    for (const from of [6, 12]) expect((await cli('slides/apply-pages', { ...await target(), operationId: `c${from}`, runId }, chunk(from))).json.status).toBe('applied');
    const document = (await http<State>('/session', {})).document;
    expect(document.generation!.status).toBe('complete');
    expect(document.pages).toHaveLength(15);
    expect(document.pages.flatMap(page => page.sourceParagraphIds).sort()).toEqual(document.script.paragraphs.map(paragraph => paragraph.id).sort());
  });
  it('[3] 手で直したページは、作り直しで上書きされず置き換え案になる', async () => {
    const { page, layer } = slot((await http<State>('/session', {})).document, 's3', 'heading');
    if (layer.content.kind !== 'text') throw new Error('見出しが文字ではありません');
    await human({ type: 'update-layer', pageId: page.id, layerId: layer.id, patch: { content: { ...layer.content, text: '手で直した見出し' } } });
    const result = (await cli('slides/apply-pages', { ...await target(), operationId: 'regen-s3', runId, regenerate: true }, [pageBody('s3', 'points')])).json;
    expect(result.pages[0]).toMatchObject({ key: 's3', result: 'proposal' });
    const document = (await http<State>('/session', {})).document, after = slot(document, 's3', 'heading').layer;
    expect(after.content.kind === 'text' && after.content.text).toBe('手で直した見出し');
    expect(document.generation!.pages.find(page => page.key === 's3')!.proposal).toBeDefined();
  });
  it('[4] テーマを変えると色と書体だけが変わり、各レイヤーの位置は変わらない', async () => {
    const before = (await http<State>('/session', {})).document, after = (await human({ type: 'set-theme', theme: { id: 'white-navy' } })).document;
    expect(after.pages.map(page => page.layers.map(layer => [layer.id, layer.visual]))).toEqual(before.pages.map(page => page.layers.map(layer => [layer.id, layer.visual])));
    expect(after.pages.flatMap(page => page.layers).some(layer => layer.content.kind === 'text' && layer.content.appearance.color === SLIDE_THEMES['white-navy'].colors.text)).toBe(true);
  });
  it('[5] 最小文字サイズで収まらない文字は「収まらない」と出る（大きさは最小を下回らない）', async () => {
    const { page, layer } = slot((await http<State>('/session', {})).document, 's5', 'left-body');
    if (layer.content.kind !== 'text') throw new Error('本文が文字ではありません');
    const document = (await human({ type: 'update-layer', pageId: page.id, layerId: layer.id, patch: { content: { ...layer.content, text: 'あ'.repeat(300) } } })).document;
    const fit = pageFit(document.pages.find(item => item.id === page.id)!);
    expect(fit).toMatchObject({ status: 'overflow', suggestions: ['shorten', 'layout'] });
    // AI の本文から組んだ文字は、自動で縮めても最小文字サイズを下回らない（人が直した 1 枚以外の全ページ）。
    expect(document.pages.filter(item => item.id !== page.id).flatMap(item => pageFit(item).slots).every(item => item.fontSize >= item.minFontSize)).toBe(true);
  });
  it('[6] 表示用 PDF のページ数が文書と一致する', async () => {
    const state = await http<State>('/session', {}), executionId = crypto.randomUUID();
    let status = await http<SlidesExportStatus>('/export', { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId, format: 'pdf' });
    while (['checking', 'rendering', 'composing'].includes(status.phase)) { await new Promise(resolve => setTimeout(resolve, 300)); status = await http(`/export/status?executionId=${executionId}`); }
    expect(status.phase).toBe('complete');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(join(root, '講義', status.files![0]!))), isOffscreenCanvasSupported: false }).promise;
    expect(pdf.numPages).toBe(state.document.pages.length);
  }, 240_000);
  it('[7] 動画に取り込んだ画像は、取り込み時の版が記録される', async () => {
    const state = await http<State>('/session', {});
    const record = await http<Json>('/video-import', { sessionId: state.sessionId, videoProjectId: 'video-case', pageIds: [state.document.pages[0]!.id] });
    expect(record.slides).toEqual({ projectId: '講義', documentId: state.document.id, revision: state.document.revision });
  }, 120_000);
});
