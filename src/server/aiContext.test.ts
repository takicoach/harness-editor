// mcp/contextTools.test.ts から写した検査。MCP の客を経由していた検査は、editorContext と contextDocuments の直接呼び出しに直した。
import { describe, expect, it } from 'vitest';
import type { AiScreen } from '../shared/aiFocus';
import type { EditorSessionSummary } from '../shared/editorSessions';
import { AiFocusRegistry } from './aiFocus';
import { contextDocuments, editorContext, type ContextToolDeps } from './aiContext';
import { AiRequestLedger, createTerminalRequest } from './aiRequests';
import { CLI_COMMANDS, type CliContext } from './cli/commands';

const screen = (projectId: string, mode: AiScreen['mode']): AiScreen => ({ projectId, projectName: `名前-${projectId}`, mode,
  target: mode === 'video' ? { kind: 'video', editorSessionId: `w-${projectId}` } : mode === 'slides' ? { kind: 'slides', documentId: 'd', sessionId: 's', revision: 2 }
    : { kind: 'thumbnail', documentId: 't', sessionId: 's', revision: 0, pageId: 'p1' }, playheadSec: mode === 'video' ? 3 : null, selection: [], materials: '素材 1 件' });
const session: EditorSessionSummary = { sessionId: 'w-a', status: 'ready', projectId: 'a', revision: 'r1', dirty: false, saving: false, humanBusy: false, elementCount: 2, expiresAt: 9, mode: 'video' };
/** context が返す命令の一覧（MCP の道具名を命令に読み替えていた頃と同じ並び。AI の受け入れに通った形を保つ）。 */
const COMMON = ['harness-editor context', 'harness-editor guide', 'harness-editor report'];
const TOOLS_OF_MODE = {
  video: ['harness-editor video read', 'harness-editor video validate', 'harness-editor video apply', 'harness-editor video runs', 'harness-editor video cancel',
    'harness-editor video work-start', 'harness-editor video work-status', 'harness-editor video work-stop',
    'harness-editor video import', 'harness-editor video import-runs', 'harness-editor video import-cancel'],
  slides: ['harness-editor slides read', 'harness-editor slides validate', 'harness-editor slides apply-outline', 'harness-editor slides apply-pages', 'harness-editor slides runs', 'harness-editor slides cancel'],
  thumbnail: ['harness-editor thumbnail begin', 'harness-editor thumbnail read', 'harness-editor thumbnail research', 'harness-editor thumbnail research-save',
    'harness-editor thumbnail frames', 'harness-editor thumbnail cutout', 'harness-editor thumbnail preview', 'harness-editor thumbnail apply', 'harness-editor thumbnail runs'],
} as const;
/** 依頼の台帳。端末の起動の世代を 1 つ始めておく（試験の依頼はこの世代で作る）。 */
function ledger(): AiRequestLedger { const requests = new AiRequestLedger(() => 1000); requests.startGeneration('terminal-1'); return requests; }
/** 利用者が案件 projectId で頼んだ（送信のフックで番号を渡した）依頼を作る。 */
const ask = (requests: AiRequestLedger, projectId: string, mode: AiScreen['mode'], source: 'terminal' | 'button' = 'terminal') =>
  requests.create({ projectId, projectName: `名前-${projectId}`, mode, source, handed: source === 'terminal' ? true : undefined });
/** MCP の試験の connect と同じ形: 呼ぶたびに今の状態を読む。 */
function reader(focus: AiFocusRegistry, documents?: ContextToolDeps['documents'], requests: AiRequestLedger = ledger()) {
  const deps: ContextToolDeps = { focus, requests, sessions: () => [session], ...(documents ? { documents } : {}) };
  return async (requestId?: string) => {
    const result = editorContext(deps, requestId);
    return { ...result, documents: await contextDocuments(deps, result.request?.projectId ?? result.screen?.projectId) };
  };
}
const PROCEED_TAIL = /tools の命令で進めてください（手順は harness-editor guide <video\|slides\|thumbnail>）。$/;

describe('context（editorContext）', () => {
  it.each(['video', 'slides', 'thumbnail'] as const)('モード %s: 今の画面・書き込み先・使える命令を返す', async (mode) => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', mode) });
    const request = ask(requests, 'a', mode);
    const result = await read(request.id);
    expect(result.screen).toMatchObject({ projectId: 'a', mode, label: expect.stringContaining('名前-a') });
    expect(result.screen!.target!.kind).toBe(mode);
    expect(result.request).toMatchObject({ id: request.id, projectId: 'a', mode, state: 'open' });
    expect(result.tools).toContain(mode === 'slides' ? 'harness-editor slides apply-pages' : mode === 'thumbnail' ? 'harness-editor thumbnail apply' : 'harness-editor video apply');
    expect(result.tools).toContain('harness-editor context');
    if (mode === 'video') expect(result.screen!.editorSession).toMatchObject({ sessionId: 'w-a', revision: 'r1' });
    if (mode === 'video') expect(result.request!.editorSession).toMatchObject({ sessionId: 'w-a' });
    // 動画をメインに取り込む命令も使える命令として載る（guide video が案内する命令と一致させる）。
    if (mode === 'video') expect(result.tools).toEqual(expect.arrayContaining(['harness-editor video import', 'harness-editor video import-runs', 'harness-editor video import-cancel']));
  });
  it.each(['video', 'slides', 'thumbnail'] as const)('モード %s: 命令の一覧が AI の受け入れに通った時と同じで、進め方は番号を付ける事と手順書で終わる', mode => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger();
    focus.claim({ pageId: 'page-0001', seq: 1, screen: screen('a', mode) });
    const request = ask(requests, 'a', mode);
    const result = editorContext({ focus, requests }, request.id);
    expect(result.tools).toEqual([...TOOLS_OF_MODE[mode], ...COMMON]);
    expect(result.next).toContain(`--request ${request.id}`);
    expect(result.next).toMatch(PROCEED_TAIL);
  });
  it('context の命令は、editorContext と同じ命令の一覧と進め方を返す（--request を受ける）', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger();
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    const request = ask(requests, 'a', 'video');
    const context = { focus, requests, editor: { sessions: { list: () => [session] } }, documents: async () => [] } as unknown as CliContext;
    const fromCommand = await CLI_COMMANDS.find(command => command.name === 'context')!.run({ request: request.id }, context) as Record<string, unknown>;
    const videoTool = CLI_COMMANDS.some(command => command.name === 'notes read') ? 'harness-editor notes read' : undefined;
    const direct = editorContext({ focus, requests, videoTool, sessions: () => [session] }, request.id);
    expect([fromCommand.tools, fromCommand.next]).toEqual([direct.tools, direct.next]);
    expect(fromCommand.tools).toEqual([...TOOLS_OF_MODE.video, ...(videoTool ? [videoTool] : []), ...COMMON]);
  });
  it('同梱部品から渡した追加命令を動画の一覧に載せる', () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger();
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    const videoTool = 'harness-editor notes read';
    expect(editorContext({ focus, requests }).tools).toEqual([...TOOLS_OF_MODE.video, ...COMMON]);
    expect(editorContext({ focus, requests, videoTool }).tools).toEqual([...TOOLS_OF_MODE.video, videoTool, ...COMMON]);
  });
  it('主画面が無ければ screen は null で、推測しないよう next で伝える', async () => {
    const result = await reader(new AiFocusRegistry(() => 1000, 15000))();
    expect(result).toMatchObject({ screen: null, request: null, openRequests: [], tools: ['harness-editor context', 'harness-editor guide', 'harness-editor report'] });
    expect(result.next).toContain('推測で案件を決めない');
  });
  it('ホームで対象を選んでいない時: 案件の一覧（projects）を読めて、書き込みは対象を選ぶか開いてもらう', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: null });
    const result = await reader(focus)();
    expect(result.screen).toBeNull();
    expect(result.tools).toEqual(['harness-editor projects', ...COMMON]);
    expect(result.next).toContain('harness-editor projects');
    expect(result.next).toContain('「対象」');
    expect(result.next).toContain('推測で案件を決めない');
  });
  it('ホームで対象を選んでいる時: 画面を開かずに --project で編集できると伝え、端末の依頼はその案件で作る', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger();
    const home: AiScreen = { projectId: 'z', projectName: '名前-z', mode: 'video', target: null, playheadSec: null, selection: [], materials: '', place: 'home' };
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: home });
    const result = await reader(focus, undefined, requests)();
    expect(result.screen).toMatchObject({ projectId: 'z', place: 'home', label: 'ホーム（対象: 名前-z）', editorSession: null });
    expect(result.tools).toEqual([...TOOLS_OF_MODE.video, ...COMMON]);
    expect(result.next).toContain('--project z');
    expect(result.next).toContain('編集画面は開いていません');
    expect(focus.view().lastRead).toMatchObject({ projectId: 'z', place: 'home' });
    expect(createTerminalRequest(focus.primary()!.screen, requests, true)).toMatchObject({ projectId: 'z', projectName: '名前-z', mode: 'video', source: 'terminal' });
  });
  it('ホームで対象を選んだ案件が別の画面で開いていれば、その編集画面を埋めて「開いていない」とは言わない', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: { projectId: 'a', projectName: '名前-a', mode: 'video', target: null, playheadSec: null, selection: [], materials: '', place: 'home' } });
    const result = await reader(focus)();
    expect(result.screen).toMatchObject({ place: 'home', editorSession: { sessionId: 'w-a', projectId: 'a' } });
    expect(result.next).not.toContain('編集画面は開いていません');
    expect(result.next).toContain('別の画面で開いています');
    expect(result.next).toContain('--project a');
  });
  it('画面が複数あっても、AI タブを開いた画面（主画面）だけを返す', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), read = reader(focus);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    focus.beat({ pageId: 'page-bbbb', seq: 1, screen: screen('b', 'slides') });
    expect((await read()).screen!.projectId).toBe('a');
  });
  it('依頼の後に別の案件へ移っても、--request の依頼の案件とモードで答え、利用者に確かめさせない', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    const request = ask(requests, 'a', 'video');
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('b', 'slides') });
    const result = await read(request.id);
    expect(result).toMatchObject({ screen: { projectId: 'b', mode: 'slides' }, request: { id: request.id, projectId: 'a', mode: 'video', label: '名前-a（動画）' } });
    expect(result.tools).toEqual([...TOOLS_OF_MODE.video, ...COMMON]);
    expect(result.next).toContain('「名前-a（動画）」');
    expect(result.next).toContain('利用者に確かめる必要はありません');
    expect(result.next).not.toContain('どちらを直すか');
    expect(result.documents).toBeNull();
  });
  it('動画の依頼の案件の編集画面が無い時も、画面を開いていなくても編集できると伝え、利用者に開いてもらわせない（M2）', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b', 'video') });
    const request = ask(requests, 'c', 'video');
    const result = await read(request.id);
    expect(result.request!.editorSession).toBeNull();
    expect(result.next).toContain('画面を開いていなくても編集できます');
    expect(result.next).toContain('--project c');
    expect(result.next).not.toContain('開いてもらってください');
  });
  it('終わった依頼は、書き込めない事を伝える。知らない番号は断る', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    const request = ask(requests, 'a', 'video');
    requests.close(request.id, 'done');
    const result = await read(request.id);
    expect(result.request).toMatchObject({ id: request.id, state: 'done' });
    expect(result.next).toContain('もう終わっています');
    expect(() => editorContext({ focus, requests }, 'r-00000000')).toThrow(/^REQUEST_UNKNOWN: /);
  });
  it('番号なし: 開いている依頼を新しい順に返し、番号で context を読み直すよう伝える（今の画面だけで決めさせない）', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b', 'video') });
    const a = ask(requests, 'a', 'video'), b = ask(requests, 'b', 'slides', 'button');
    const closed = ask(requests, 'c', 'video'); requests.close(closed.id, 'done');
    const result = await read();
    expect(result.request).toBeNull();
    expect(result.openRequests.map(item => item.id)).toEqual([b.id, a.id]);
    expect(result.next).toContain('harness-editor context --request');
  });
  it('フックの無い AI（端末で Enter の時に作った依頼）: 番号なしの context が、まだ渡していない一番古い依頼を 1 件渡す。2 件以上たまっている時は、その事と順番を返す', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b', 'video') });
    const first = requests.create({ projectId: 'a', projectName: '名前-a', mode: 'video', source: 'terminal' });
    const second = requests.create({ projectId: 'b', projectName: '名前-b', mode: 'slides', source: 'terminal' });
    const handed = await read();
    expect(handed.request).toMatchObject({ id: first.id, projectId: 'a' });
    expect(handed.queuedTerminalRequests.map(item => item.id)).toEqual([second.id]);
    expect(handed.next).toContain('いま届いた依頼');
    expect(handed.next).toContain('ほかに 1 件');
    expect(handed.next).toContain(`--request ${first.id}`);
    expect(handed.tools).toEqual([...TOOLS_OF_MODE.video, ...COMMON]);
    const next = await read();
    expect(next.request).toMatchObject({ id: second.id, mode: 'slides' });
    expect(next.queuedTerminalRequests).toEqual([]);
    expect(next.next).not.toContain('ほかに');
    expect((await read()).request).toBeNull();
  });
  it('フックの無い AI: 渡せる依頼も開いている端末からの依頼も無ければ、文字の無い Enter の控え（履歴から送った依頼）を依頼にして渡す', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b', 'slides') });
    requests.noteBareSubmit(screen('a', 'video'));
    const handed = await read();
    expect(handed.request).toMatchObject({ projectId: 'a', mode: 'video', source: 'terminal', state: 'open' });
    expect(handed.next).toContain('いま届いた依頼');
    expect(handed.next).toContain(`--request ${handed.request!.id}`);
    expect(handed.openRequests.map(item => item.id)).toEqual([handed.request!.id]);
    expect((await read()).request).toBeNull();
  });
  it('開いている端末からの依頼がある時は、控えを依頼にしない（許可や選択への答えを依頼に化けさせない）', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), requests = ledger(), read = reader(focus, undefined, requests);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    requests.noteBareSubmit(screen('a', 'video'));
    const open = ask(requests, 'b', 'video');
    const result = await read();
    expect(result.request).toBeNull();
    expect(result.openRequests.map(item => item.id)).toEqual([open.id]);
  });
  it('呼ばれた時の主画面を「AI が最後に確認」に残す', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), read = reader(focus);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'slides') });
    await read();
    expect(focus.view().lastRead).toMatchObject({ projectId: 'a', mode: 'slides' });
  });
});

describe('context の書類（contextDocuments）', () => {
  it('開いている案件の書類を、相対パスと絶対パスで返す', async () => {
    const seen: string[] = [];
    const focus = new AiFocusRegistry(() => 1000, 15000), read = reader(focus, async (id) => { seen.push(id); return [{ path: '台本/a.txt', sizeBytes: 3, absolutePath: '/p/a/資料/台本/a.txt' }]; });
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    expect((await read()).documents).toEqual([{ path: '台本/a.txt', absolutePath: '/p/a/資料/台本/a.txt' }]);
    expect(seen).toEqual(['a']);
  });
  it('一覧を読めなくても応答は返し、documents は null にする', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), read = reader(focus, async () => { throw new Error('外付けが応答しません'); });
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'video') });
    const context = await read();
    expect(context.documents).toBeNull();
    expect(context.screen!.projectId).toBe('a');
  });
  it('案件を開いていない時は null', async () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), read = reader(focus, async () => []);
    expect((await read()).documents).toBeNull();
  });
});
