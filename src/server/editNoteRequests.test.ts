import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applySequenceCommand } from '../core/sequence/commands';
import { fixture } from '../core/sequence/fixtures';
import type { SequenceDocument } from '../core/sequence/model';
import type { AiScreen } from '../shared/aiFocus';
import { AiAgentStateRegistry } from './aiAgentState';
import { AiFocusRegistry } from './aiFocus';
import { handleTerminalInput } from './aiTerminalInput';
import { AiRequestLedger } from './aiRequests';
import { createEditNoteRequests, editNoteRequestBodySchema, editNotesFirstPrompt, editNotesRequestText, EDIT_NOTES_WORKFLOW, LAUNCH_TIMEOUT_MS, SUBMIT_DELAY_MS, type EditNoteRequestDeps } from './editNoteRequests';
import { createInstructionInbox } from './instructionInbox';
import { SequenceService } from './sequence/service';
import { SequenceStore } from './sequence/store';

const AT = '2026-10-16T01:02:03.000Z', CTX = { editorDir: '/editor', port: 2361, env: {} };
const screen = (projectId: string): AiScreen => ({ projectId, projectName: '名前', mode: 'video', target: null, playheadSec: null, selection: [], materials: '' });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('編集指示の案内と依頼文', () => {
  it('動画の追加手順は指示の取得・状態変更・位置の判定を伝える', () => {
    for (const word of ['harness-editor notes read', 'set-edit-note-status', 'fixable']) expect(EDIT_NOTES_WORKFLOW).toContain(word);
    // 0.9.0 で無料。有料のスキルが 1 つも無くても進められるよう、手順と依頼文はスキルに頼らず harness-editor の命令だけで書く。
    for (const text of [EDIT_NOTES_WORKFLOW, editNotesRequestText('enr-1', 2)]) expect(text).not.toMatch(/スキル|skill|SKILL\.md|\/[a-z-]+:[a-z-]+/i);
  });
  it('依頼文は 1 行で、起動する時は今の案件だけを前に付ける', () => {
    const text = editNotesRequestText('enr-1', 3);
    expect(text).toBe('編集指示の依頼 enr-1（3 件）: この案件の編集指示の依頼 enr-1 を harness-editor notes read で読み、後ろの指示から順に直してください。直す時は、編集と同じ harness-editor video apply に set-edit-note-status（対応済み・一言）を含めてください。位置が特定できない指示は直さず、理由を書いて残してください。指示にない所は変えないでください。');
    expect(text).not.toMatch(/[\r\n]|(?<![a-z_-])(editor|slides|thumbnail)_|report_instruction_status/);
    expect(editNotesFirstPrompt({ projectName: '解説', mode: 'video' }, text)).toBe(`利用者はいま「解説（動画）」を開いている。次の依頼を進める。${text}`);
    expect(editNotesFirstPrompt(null, text)).toBe(`次の依頼を進める。${text}`);
  });
});

function harness(options: { terminal?: 'idle' | 'running' | 'exited'; tool?: 'claude' | 'codex' | 'antigravity' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'edit-notes-')); dirs.push(dir);
  let doc: SequenceDocument = fixture(); doc.main = { videoTrackId: 'v1' };
  for (const frame of [30, 60, 120]) doc = applySequenceCommand(doc, { type: 'add-edit-note', text: `指示 ${frame}`, frame, at: AT });
  new SequenceStore(dir).save({ expectedSavedRevision: null, executionId: 'seed', document: { ...doc, revision: 0 } });
  const sequence = new SequenceService();
  sequence.open(dir);
  const clock = { now: 1000 }, agent = new AiAgentStateRegistry(() => clock.now);
  const focus = new AiFocusRegistry(() => clock.now, 1e9);
  focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('p1') });
  const inbox = createInstructionInbox();
  // 依頼の台帳（本物は aiRequests。受け箱の依頼が終われば同じ番号を閉じる）。端末 sid-1 の世代を始めてある。
  const ledger = new AiRequestLedger(() => clock.now); ledger.followInbox(inbox);
  if ((options.terminal ?? 'running') === 'running') ledger.startGeneration('sid-1');
  let terminal = options.terminal ?? 'running', sid = 'sid-1', startedAt: number | null = 500, draft = false;
  let toolStatus: 'ready' | 'missing' | 'login' = 'ready';
  const tool = options.tool ?? 'claude';
  const pasted: string[] = [], written: string[] = [];
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  // 本物の起動は、起動の知らせ（onSpawn）で AI の状態と依頼の台帳の世代を始め直す。
  const ensure = vi.fn(async () => { terminal = 'running'; startedAt = clock.now; sid = 'sid-launched'; agent.started(sid, true, true); ledger.startGeneration(sid); return { ok: true as const }; });
  let ids = 0;
  /** 入力欄に何かが入った（本物は ptySessions.onPaste と端末の打鍵から aiAgentState.noteInput を呼ぶ）。 */
  const entered = () => agent.noteInput();
  const deps: EditNoteRequestDeps = {
    now: () => clock.now, newId: () => `enr-${++ids}`, projectDir: () => dir, projectRoot: () => dir, sequence,
    pty: { state: () => terminal, currentTool: () => tool, sessionId: () => sid, startedAt: () => startedAt,
      paste: text => { pasted.push(text); entered(); return { ok: true }; }, write: data => { written.push(data); }, ensure },
    focus, inbox, agent, ledger, terminalInput: data => handleTerminalInput(data, { focus, inbox, input: agent }), hasDraft: () => draft,
    aiCalledSince: () => false,
    toolStatus: async () => toolStatus,
    schedule: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
  };
  const requests = createEditNoteRequests(deps);
  const current = () => sequence.inspect(dir, '', true);
  const create = (noteIds?: string[], target = requests) => { const state = current(); return target.create({ projectId: 'p1', sessionId: state.sessionId,
    expectedRevision: state.document.revision, noteIds: noteIds ?? state.document.editNotes!.map(note => note.id), theme: 'dark', tool }, CTX); };
  const fire = (ms: number) => { for (const timer of timers.filter(item => item.ms === ms && !item.cancelled)) { timer.cancelled = true; timer.fn(); } };
  return {
    dir, sequence, agent, focus, inbox, ledger, pasted, written, clock, requests, ensure, deps, create, fire,
    notes: () => current().document.editNotes!,
    /** 依頼して 400ms 後の確かめ直しまで進める（応答は確かめ直しの後に返る）。 */
    settle: (noteIds?: string[], target = requests) => { const pending = create(noteIds, target); fire(SUBMIT_DELAY_MS); return pending; },
    save: () => { const state = current(); sequence.save(dir, { sessionId: state.sessionId, executionId: `save-${state.document.revision}`, expectedRevision: state.document.revision, expectedSavedRevision: state.savedRevision }); },
    cancel: (requestId: string, target = requests) => { const state = current(); return target.cancel({ projectId: 'p1', requestId, sessionId: state.sessionId, expectedRevision: state.document.revision }); },
    /** 画面のボタンの依頼を入力欄に貼る（受け箱に送信待ちで記録し、入力欄に文が入る）。 */
    buttonPaste: (projectId: string, text = 'ボタンの依頼') => {
      const { record } = inbox.enqueuePasted({ projectId, projectDir: projectId === 'p1' ? dir : `/${projectId}`, text, context: { frame: 0, timeSec: 0, selection: null } });
      entered();
      return record;
    },
    setDraft: (value: boolean) => { draft = value; }, setSid: (value: string) => { sid = value; }, setToolStatus: (value: typeof toolStatus) => { toolStatus = value; },
  };
}
/** 入力待ち。前の送信（UserPromptSubmit）の後に入力欄へ何も入っていない。 */
/** 利用者の送信の Enter（端末の入力の記録の道で控える）と、その送信の知らせ。 */
const send = (h: ReturnType<typeof harness>) => { h.agent.noteInput(true); h.agent.receive('sid-1', 'UserPromptSubmit', {}); };
/** 入力待ちで送信し（番号を控える）、その知らせの後に入力待ちへ戻る。 */
const idle = (h: ReturnType<typeof harness>) => { h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Stop', {}); send(h); h.agent.receive('sid-1', 'Stop', {}); };
const working = (h: ReturnType<typeof harness>) => { h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Stop', {}); send(h); };
const allOpen = (h: ReturnType<typeof harness>) => h.notes().every(note => note.status === 'open');

describe('編集指示の依頼', () => {
  it('入力待ちなら、指示を requested にして保存し、依頼文を貼ってから Enter を利用者の Enter と同じ道で送る（依頼した時点がこの案件になる）', async () => {
    const h = harness(); idle(h);
    const pending = h.create();
    expect(h.notes().map(note => [note.status, note.aiRequestId])).toEqual([['requested', 'enr-1'], ['requested', 'enr-1'], ['requested', 'enr-1']]);
    expect(new SequenceStore(h.dir).load()!.document.editNotes!.every(note => note.status === 'requested')).toBe(true);
    expect(h.pasted).toEqual([expect.stringMatching(/^【案件「名前」（ID: p1）】編集指示の依頼 enr-1（3 件）: .*（依頼 #1）$/)]);
    expect(h.written).toEqual([]);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual(['\r']);
    const { request, session } = await pending;
    expect(request).toMatchObject({ id: 'enr-1', state: 'sent', action: 'submitted', remaining: 3 });
    expect(session.dirty).toBe(false);
    expect(h.focus.request()?.projectId).toBe('p1');
    expect(h.inbox.list('p1')[0]!.status).toBe('processing');
    // 受け箱と同じ番号で依頼の台帳にも作り、その番号で p1 に書ける。
    expect(h.ledger.checkWrite('inst-1', 'p1')).toMatchObject({ id: 'inst-1', projectId: 'p1', mode: 'video', source: 'button' });
  });
  it('作業中は保留し、Stop の知らせの後に確かめ直して送る', async () => {
    const h = harness(); working(h);
    expect((await h.create()).request).toMatchObject({ state: 'queued', action: 'queued', message: 'AI の作業が終わり次第、自動で依頼します' });
    expect(h.pasted).toEqual([]);
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toHaveLength(1);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual(['\r']);
  });
  it('許可の確認待ちでは貼らず、Enter も送らない', async () => {
    const h = harness(); h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    expect((await h.create()).request).toMatchObject({ state: 'queued', message: 'AI が許可の確認を待っています。終わり次第、自動で依頼します' });
    h.requests.onAgentEvent(); h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toEqual([]);
    expect(h.written).toEqual([]);
  });
  it('利用者の書きかけがある時は依頼を作らず、指示は open のまま', async () => {
    const h = harness(); idle(h); h.setDraft(true);
    await expect(h.create()).rejects.toMatchObject({ status: 409, reason: 'AI_INPUT_DRAFT' });
    expect(allOpen(h)).toBe(true);
  });
  it('保留中に端末のセッションが変わったら、送らずに取り消して open に戻す', async () => {
    const h = harness(); working(h);
    await h.create();
    h.setSid('sid-2'); h.agent.started('sid-2', true, true); h.agent.receive('sid-2', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'cancelled', message: 'AI が起動し直されたため取り消しました。もう一度押してください' });
    expect(allOpen(h)).toBe(true);
  });
  it('ほかの案件の依頼が作業中なら、貼るだけにする', async () => {
    const h = harness(); idle(h);
    h.inbox.enqueuePasted({ projectId: 'p2', projectDir: '/p2', text: '別の依頼', context: { frame: 0, timeSec: 0, selection: null } });
    h.inbox.markPastedSubmitted();
    expect((await h.create()).request).toMatchObject({ state: 'sent', action: 'pasted', message: 'AI の入力欄に貼りました。AI タブで Enter を押してください' });
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
  });
  it('Codex は入力待ちに見えても貼るだけで、Enter を送らない', async () => {
    const h = harness({ tool: 'codex' }); idle(h);
    expect((await h.create()).request.action).toBe('pasted');
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
  });
  it('AI が動いていなければ最初の依頼として起動し（Enter は送らない）、60 秒入らなければ取り消して open に戻す', async () => {
    const h = harness({ terminal: 'exited' }); h.clock.now = 2000;
    const { request } = await h.create();
    expect(request).toMatchObject({ state: 'launching', action: 'launched' });
    expect(h.ensure).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'work', port: 2361, theme: 'dark', tool: 'claude',
      firstPrompt: expect.stringContaining('次の依頼を進める。【案件「名前」（ID: p1）】編集指示の依頼 enr-1（3 件）') }));
    expect(h.focus.request()?.projectId).toBe('p1');
    // 起動の後（新しい世代）に台帳へ作るので、起動した AI がその番号で書ける。
    expect(h.ledger.checkWrite('inst-1', 'p1')).toMatchObject({ id: 'inst-1', generation: 'sid-launched' });
    expect(h.inbox.list('p1')[0]!.status).toBe('processing');
    expect(h.written).toEqual([]);
    h.fire(LAUNCH_TIMEOUT_MS);
    expect(h.requests.view('p1')).toMatchObject({ state: 'cancelled', message: 'AI が起動しませんでした。もう一度押してください' });
    expect(allOpen(h)).toBe(true);
    expect(h.inbox.list('p1')[0]).toMatchObject({ status: 'failed', reply: '依頼を取り消しました' });
    // 取り消した依頼の番号では、もう書けない。
    expect(h.ledger.checkWrite('inst-1', 'p1')).toMatchObject({ code: 'REQUEST_CLOSED' });
  });
  it('未起動からの依頼は、説明書を付けず、命令の名前の依頼文と今の画面だけを渡す', async () => {
    const h = harness({ terminal: 'exited' });
    await h.create();
    const prompt = (h.ensure.mock.calls as unknown as Array<[{ firstPrompt: string }]>)[0]![0].firstPrompt;
    expect(prompt).not.toContain('このエディタ（Harness Editor）では');
    expect(prompt).not.toMatch(/editor_notes|editor_apply/);
    expect(prompt).toContain('次の依頼を進める。【案件「名前」（ID: p1）】編集指示の依頼 enr-1（3 件）');
    expect(prompt).toContain('harness-editor notes read');
    expect(prompt).toContain('harness-editor video apply');
  });
  it('起動の知らせが届けば、60 秒の見張りは取り消さない', async () => {
    const h = harness({ terminal: 'exited' });
    await h.create();
    h.agent.receive('sid-launched', 'SessionStart', { source: 'startup' }); h.requests.onAgentEvent();
    h.fire(LAUNCH_TIMEOUT_MS);
    expect(h.requests.view('p1')).toMatchObject({ state: 'sent', action: 'launched' });
  });
  it('AI が入っていない・ログインしていない時は依頼を作らない', async () => {
    const h = harness({ terminal: 'exited' });
    h.setToolStatus('missing');
    await expect(h.create()).rejects.toMatchObject({ status: 409, reason: 'AI_NOT_INSTALLED' });
    h.setToolStatus('login');
    await expect(h.create()).rejects.toMatchObject({ status: 409, reason: 'AI_LOGIN_REQUIRED' });
    expect(allOpen(h)).toBe(true);
    expect(h.ensure).not.toHaveBeenCalled();
  });
  it('同じ案件で依頼中の指示が残っている間は、新しい依頼を受けない（二重押し）', async () => {
    const h = harness(); working(h);
    await h.create();
    await expect(h.create()).rejects.toMatchObject({ status: 409, reason: 'EDIT_NOTES_REQUEST_ACTIVE' });
  });
  it('「前の依頼を取り消す」で open に戻し、保留していた依頼は送らない', async () => {
    const h = harness(); working(h);
    await h.create();
    h.cancel('enr-1');
    expect(allOpen(h)).toBe(true);
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toEqual([]);
    expect(h.requests.view('p1')?.state).toBe('cancelled');
  });
  it('送った後に AI が止まり、依頼中の指示が残っていれば「止まっています」にする', async () => {
    const h = harness(); idle(h);
    await h.settle();
    h.clock.now = 5000; h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.requests.view('p1')).toMatchObject({ state: 'stalled', message: '依頼が止まっています。AI タブで続きを頼むか、取り消してください' });
  });
  it('AI が終了したら保留の依頼を取り消し、指示を open に戻す', async () => {
    const h = harness(); working(h);
    await h.create();
    h.requests.onTerminalExit();
    expect(h.requests.view('p1')).toMatchObject({ state: 'cancelled', message: 'AI が終了したため取り消しました' });
    expect(allOpen(h)).toBe(true);
  });
  it('案件を消したら保留を捨てる（送らない）。ゴミ箱から戻した案件では「止まっています」として取り消せる', async () => {
    const h = harness(); working(h);
    await h.create();
    renameSync(h.dir, `${h.dir}-trash`);
    h.requests.cancelForProject('p1');
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'cancelled', message: '案件を消したため取り消しました' });
    renameSync(`${h.dir}-trash`, h.dir);
    expect(h.requests.view('p1')).toMatchObject({ id: 'enr-1', state: 'stalled' });
  });
});

describe('編集指示の依頼: Enter を送ってはいけない場面', () => {
  it('状態が分からない（起動後に知らせがまだ 1 件も無い）時は貼るだけ', async () => {
    const h = harness(); h.agent.started('sid-1', true, true);
    expect((await h.create()).request).toMatchObject({ state: 'sent', action: 'pasted' });
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toHaveLength(1);
    expect(h.written).toEqual([]);
  });
  it('主画面が別の案件なら貼るだけ', async () => {
    const h = harness(); idle(h);
    h.focus.claim({ pageId: 'page-bbbb', seq: 1, screen: screen('p2') });
    expect((await h.create()).request).toMatchObject({ state: 'sent', action: 'pasted' });
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
  });
  it.each([
    ['利用者が書き始めた', (h: ReturnType<typeof harness>) => h.setDraft(true)],
    ['許可の確認待ちになった', (h: ReturnType<typeof harness>) => { h.agent.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' }); }],
    ['作業中になった', (h: ReturnType<typeof harness>) => { h.agent.receive('sid-1', 'UserPromptSubmit', {}); }],
    ['端末のセッションが変わった', (h: ReturnType<typeof harness>) => h.setSid('sid-2')],
    ['主画面が別の案件に移った', (h: ReturnType<typeof harness>) => h.focus.claim({ pageId: 'page-bbbb', seq: 1, screen: screen('p2') })],
  ] as const)('貼ってから Enter までの間に%s時は Enter を送らず、貼ったままにする（応答も「貼った」）', async (_label, change) => {
    const h = harness(); idle(h);
    const pending = h.create();
    change(h);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect((await pending).request.action).toBe('pasted');
    expect(h.requests.view('p1')?.action).toBe('pasted');
  });
  it('貼ってから Enter までの間に取り消したら、Enter を送らない', async () => {
    const h = harness(); idle(h);
    const pending = h.create();
    h.cancel('enr-1');
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect((await pending).request.state).toBe('cancelled');
    expect(h.requests.view('p1')?.state).toBe('cancelled');
  });
  it('保留中に書きかけができたら、Stop の後も送らずに待ち、書きかけが無くなった次の入力待ちで送る', async () => {
    const h = harness(); working(h);
    await h.create();
    h.setDraft(true);
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'queued', message: 'AI の入力欄に書きかけの文があります。書きかけを送ると、続けて依頼します。消した時は少し後に入力欄へ貼ります' });
    h.setDraft(false);
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toHaveLength(1);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual(['\r']);
  });
  it('エディターを再起動して台帳が空でも、文書に依頼中の指示が残っていれば新しい依頼を受けない', async () => {
    const h = harness(); working(h);
    const [first, second, third] = h.notes().map(note => note.id);
    await h.create([first!, second!]);
    const restarted = createEditNoteRequests(h.deps);
    await expect(h.create([third!], restarted)).rejects.toMatchObject({ status: 409, reason: 'EDIT_NOTES_REQUEST_ACTIVE' });
    expect(h.notes().find(note => note.id === third)?.status).toBe('open');
  });
  it('ほかの案件のボタンの依頼が入力欄に貼られたままなら、貼るだけにする（その文まで送らない）', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2', '別の案件の依頼');
    expect((await h.settle()).request).toMatchObject({ state: 'sent', action: 'pasted', reason: 'input-dirty',
      message: 'AI の入力欄にほかの文が残っているかもしれません。入力欄の中身を確かめてから Enter を押してください' });
    expect(h.written).toEqual([]);
    expect(h.inbox.list('p2')[0]!.status).toBe('pending');
  });
  it('同じ案件のボタンの依頼が貼られたままでも、貼るだけにする（利用者の Enter を待つ依頼をサーバーが送らない）', async () => {
    const h = harness(); idle(h);
    const button = h.buttonPaste('p1');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
    expect(h.inbox.list('p1').find(item => item.id === button.id)!.status).toBe('pending');
  });
  it('貼ってから 400ms の間に利用者が先に Enter したら、サーバーは 2 回目の Enter を送らない', async () => {
    const h = harness(); idle(h);
    const pending = h.create();
    h.deps.terminalInput('\r');
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect(h.focus.request()?.projectId).toBe('p1');
    expect(h.inbox.list('p1')[0]!.status).toBe('processing');
    expect((await pending).request.action).toBe('pasted');
  });
  it('保留中に入力欄へ貼り付けが入ったら、入力待ちに戻った時に貼るだけにする（Enter は送らない）', async () => {
    const h = harness(); working(h);
    await h.create();
    h.buttonPaste('p1');
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toHaveLength(1);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'sent', action: 'pasted' });
  });
  it('同じ依頼で知らせが続けて届いても、貼るのも Enter も 1 回だけ', async () => {
    const h = harness(); working(h);
    await h.create();
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    h.agent.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' }); h.requests.onAgentEvent();
    h.fire(SUBMIT_DELAY_MS); h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toHaveLength(1);
    expect(h.written).toEqual(['\r']);
  });
  it('60 秒の時間切れで取り消した後に Stop が届いても送らない', async () => {
    const h = harness({ terminal: 'exited' });
    await h.create();
    h.fire(LAUNCH_TIMEOUT_MS);
    h.agent.receive('sid-launched', 'Stop', {}); h.requests.onAgentEvent();
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toEqual([]);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')?.state).toBe('cancelled');
  });
  it('保留中に主画面が別の案件へ移ってから Stop が届いたら、送らずに取り消す', async () => {
    const h = harness(); working(h);
    await h.create();
    h.focus.claim({ pageId: 'page-bbbb', seq: 1, screen: screen('p2') });
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toEqual([]);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'cancelled', message: '案件の画面が閉じられたため取り消しました' });
    expect(allOpen(h)).toBe(true);
  });
});


describe('編集指示の依頼: 入力欄が空と言えるのは送信（UserPromptSubmit）の知らせの後だけ', () => {
  it('(i) 前の依頼を取り消しても入力欄に貼った文は残るので、次の依頼は貼るだけ', async () => {
    const h = harness(); h.agent.started('sid-1', true, true);
    expect((await h.create()).request.action).toBe('pasted');
    h.cancel('enr-1'); h.save();
    h.agent.receive('sid-1', 'Stop', {});
    expect((await h.settle()).request).toMatchObject({ id: 'enr-2', action: 'pasted' });
    expect(h.written).toEqual([]);
  });
  it('(ii) 消した案件のボタンの依頼が受け箱から外れても、入力欄の文は残るので貼るだけ', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2'); h.inbox.failPendingFor('p2');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('(a) 貼った文の文字数ぶん Backspace を押しても（依頼番号の分が残りうる）貼るだけ', async () => {
    const h = harness(); idle(h);
    const text = '別の案件の依頼';
    h.buttonPaste('p2', text);
    h.deps.terminalInput('\x7f'.repeat([...text].length)); h.deps.terminalInput('\r');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('(b) 消した後に別の文が貼られ、それが受け箱から外れても貼るだけ', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2'); h.deps.terminalInput('\x15');
    h.buttonPaste('p3'); h.inbox.failPendingFor('p3');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('消す操作（← の後の Ctrl+U・Backspace・Ctrl+C）だけでは空と見なさない', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2');
    h.deps.terminalInput('\x1b[D\x15'); h.deps.terminalInput('\x7f'.repeat(50)); h.deps.terminalInput('\x03');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('入力欄の文が送られた（UserPromptSubmit）後に何も入っていなければ、Enter を 1 回送る', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p1'); h.deps.terminalInput('\r');
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {});
    expect((await h.settle()).request).toMatchObject({ state: 'sent', action: 'submitted' });
    expect(h.written).toEqual(['\r']);
  });
  it('別の端末のセッションの UserPromptSubmit では空と見なさない', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2');
    h.agent.receive('sid-2', 'UserPromptSubmit', {});
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('起動直後（知らせの前）の入力欄は空と見なさない。入力待ちの知らせだけでも空と見なさない', async () => {
    const h = harness(); h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Stop', {});
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('貼ってから Enter までの間に利用者が文字を打ったら（書きかけの記録とは別に、入力欄の記録で）送らない', async () => {
    const h = harness(); idle(h);
    const pending = h.create();
    h.deps.terminalInput('a');
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect((await pending).request.action).toBe('pasted');
  });
});

describe('編集指示の依頼: 文字ではない打鍵と、送信の知らせの時点', () => {
  it.each([['↑（前の依頼文が戻る）', '\x1b[A'], ['Ctrl+V（画像の貼り付け）', '\x16'], ['Esc', '\x1b']])('%s の後は Enter を送らず、理由つきで貼るだけ', async (_label, key) => {
    const h = harness(); idle(h);
    h.deps.terminalInput(key);
    expect((await h.settle()).request).toMatchObject({ action: 'pasted', reason: 'input-dirty',
      message: 'AI の入力欄にほかの文が残っているかもしれません。入力欄の中身を確かめてから Enter を押してください' });
    expect(h.written).toEqual([]);
  });
  it('貼ってから Enter までの間に ↑ を押したら送らない', async () => {
    const h = harness(); idle(h);
    const pending = h.create();
    h.deps.terminalInput('\x1b[A');
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect((await pending).request.action).toBe('pasted');
  });
  it('送信の Enter の後、知らせが届く前に貼られた文は、知らせが届いても空と見なさない', async () => {
    const h = harness(); h.agent.started('sid-1', true, true);
    h.deps.terminalInput('abc'); h.deps.terminalInput('\r');
    h.buttonPaste('p2');
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {});
    h.inbox.failPendingFor('p2');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('入力待ちで打って送信し、知らせの後に何も入れていなければ今どおり Enter を 1 回送る（理由は入力待ち）', async () => {
    const h = harness(); h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Stop', {});
    h.deps.terminalInput('abc'); h.deps.terminalInput('\r');
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {});
    expect((await h.settle()).request).toMatchObject({ action: 'submitted', reason: 'idle', message: 'AI に依頼しました。AI が直し始めます' });
    expect(h.written).toEqual(['\r']);
  });
  it('ほかの理由で貼るだけの時は、ふつうの「貼りました」と理由を返す', async () => {
    const h = harness({ tool: 'codex' }); idle(h);
    expect((await h.settle()).request).toMatchObject({ action: 'pasted', reason: 'codex', message: 'AI の入力欄に貼りました。AI タブで Enter を押してください' });
  });
  it('Antigravity もフックが無いので、Codex と同じく貼るだけにして「貼りました」と返す', async () => {
    const h = harness({ tool: 'antigravity' }); idle(h);
    expect((await h.settle()).request).toMatchObject({ action: 'pasted', reason: 'codex', message: 'AI の入力欄に貼りました。AI タブで Enter を押してください' });
  });
  it('Codex でも入力欄にほかの文が入っているかもしれない時は、中身を確かめてもらう文言にする', async () => {
    const h = harness({ tool: 'codex' }); idle(h);
    h.buttonPaste('p2');
    expect((await h.settle()).request).toMatchObject({ action: 'pasted', reason: 'input-dirty',
      message: 'AI の入力欄にほかの文が残っているかもしれません。入力欄の中身を確かめてから Enter を押してください' });
  });
});


describe('編集指示の依頼: 送信しない Enter', () => {
  it('知らせの前の Enter（状態が分からない）を挟んで貼られた文は、知らせが届いても空と見なさない', async () => {
    const h = harness(); h.agent.started('sid-1', true, true);
    h.deps.terminalInput('abc'); h.deps.terminalInput('\r');
    h.buttonPaste('p2'); h.deps.terminalInput('\r');
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {});
    h.inbox.failPendingFor('p2');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
  it('許可の確認への答えの Enter は送信として控えない（その後の知らせでも空にしない）', async () => {
    const h = harness(); idle(h);
    h.buttonPaste('p2');
    h.agent.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    h.deps.terminalInput('\r');
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); h.agent.receive('sid-1', 'Stop', {});
    h.inbox.failPendingFor('p2');
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
});
describe('編集指示の依頼: 端末が自動で送る報告', () => {
  it.each([['フォーカス', '\x1b[O'], ['カーソル位置', '\x1b[12;40R'], ['端末の種類', '\x1b[?1;2c'], ['端末の種類（2 次）', '\x1b[>0;276;0c'],
    ['モード', '\x1b[?2004;1$y'], ['キーボードの方式', '\x1b[?1u'], ['色', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'], ['色（BEL）', '\x1b]4;1;rgb:cdcd/0000/0000\x07']])
  ('%s の報告だけが来ても空のまま（Enter を 1 回送る）', async (_label, report) => {
    const h = harness(); idle(h);
    h.deps.terminalInput(report);
    expect((await h.settle()).request).toMatchObject({ action: 'submitted', reason: 'idle' });
    expect(h.written).toEqual(['\r']);
  });
  it.each([['報告とキーの混ざり', 'a\x1b[O'], ['キーの kitty 形式（a）', '\x1b[97u'], ['マウスの報告', '\x1b[<0;10;5M'], ['Ctrl+F3（カーソル位置と同じ形）', '\x1b[1;5R'],
    ['Cmd+F3', '\x1b[1;9R'], ['Shift+Alt+Ctrl+Cmd+F3', '\x1b[1;16R']])
  ('%s は数える（貼るだけ）', async (_label, key) => {
    const h = harness(); idle(h);
    h.deps.terminalInput(key);
    expect((await h.settle()).request.action).toBe('pasted');
    expect(h.written).toEqual([]);
  });
});
describe('編集指示の依頼: 台帳に無いのに文書で依頼中の指示（再起動・取り消しの後に保存していない）', () => {
  it('「止まっています」の依頼として見え、取り消すと一言なしの open に戻り、保存すれば新しい依頼を受ける', async () => {
    const h = harness(); working(h);
    await h.create();
    const restarted = createEditNoteRequests(h.deps);
    expect(restarted.view('p1')).toMatchObject({ id: 'enr-1', projectId: 'p1', state: 'stalled', remaining: 3,
      message: '依頼が止まっています。AI タブで続きを頼むか、取り消してください' });
    expect(restarted.view('p1')!.noteIds).toHaveLength(3);
    h.cancel('enr-1', restarted);
    expect(h.notes().every(note => note.status === 'open' && note.aiSummary === undefined)).toBe(true);
    expect(restarted.view('p1')).toBeNull();
    h.save();
    await expect(h.create(undefined, restarted)).resolves.toMatchObject({ request: { id: 'enr-2', state: 'queued' } });
  });
  it('取り消した依頼の指示を open に戻せなかった時も「止まっています」で見せる（取り消し直せる）', async () => {
    const h = harness(); working(h);
    await h.create();
    const reopen = vi.spyOn(h.sequence, 'execute').mockImplementationOnce(() => { throw new Error('書き込めませんでした'); });
    h.requests.onTerminalExit();
    reopen.mockRestore();
    expect(h.notes().every(note => note.status === 'requested')).toBe(true);
    expect(h.requests.view('p1')).toMatchObject({ id: 'enr-1', state: 'stalled' });
    h.cancel('enr-1');
    expect(allOpen(h)).toBe(true);
  });
});

describe('編集指示の依頼: 確認・選択の画面と idle_prompt（Enter が既定の答えを選ばない）', () => {
  /** idle_prompt（約 60 秒の入力待ち）の知らせを受け、保留を確かめ直す。 */
  const idlePrompt = (h: ReturnType<typeof harness>) => { h.agent.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' }); h.requests.onAgentEvent(); };
  it('作業中 → 許可の確認 → 依頼（保留）→ idle_prompt でも、確認の後に入力が無ければ貼らず Enter も送らない', async () => {
    const h = harness(); working(h);
    h.agent.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    expect((await h.create()).request).toMatchObject({ state: 'queued', reason: 'permission' });
    idlePrompt(h);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toEqual([]);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'queued', reason: 'permission' });
  });
  it('確認の後に利用者の入力（Esc など）があってからの idle_prompt は入力待ちに戻すが、貼るだけ（Enter なし）', async () => {
    const h = harness(); working(h);
    h.agent.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    await h.create();
    h.deps.terminalInput('\x1b');
    idlePrompt(h);
    expect(h.pasted).toHaveLength(1);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ state: 'sent', action: 'pasted', reason: 'input-dirty' });
  });
  it('作業中 → idle_prompt（Stop を経ずに入力待ち）は貼るだけ（Enter なし）', async () => {
    const h = harness(); working(h);
    await h.create();
    idlePrompt(h);
    expect(h.pasted).toHaveLength(1);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ action: 'pasted', reason: 'input-dirty' });
  });
  it.each([
    ['PermissionRequest', 'PermissionRequest', {}],
    ['elicitation_dialog', 'Notification', { notification_type: 'elicitation_dialog' }],
    ['elicitation_url_dialog', 'Notification', { notification_type: 'elicitation_url_dialog' }],
    ['agent_needs_input', 'Notification', { notification_type: 'agent_needs_input' }],
  ] as const)('%s の後は依頼を保留し、idle_prompt が来ても Enter を送らない', async (_label, event, payload) => {
    const h = harness(); working(h);
    h.agent.receive('sid-1', event, payload); h.requests.onAgentEvent();
    expect((await h.create()).request).toMatchObject({ state: 'queued', reason: 'permission',
      message: 'AI が許可の確認を待っています。終わり次第、自動で依頼します' });
    idlePrompt(h);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.pasted).toEqual([]);
    expect(h.written).toEqual([]);
  });
  it('送信の Enter の知らせが届く前に補完を選ぶ Enter を押した時は、作業の後も空と見なさず貼るだけ', async () => {
    const h = harness(); h.agent.started('sid-1', true, true); h.agent.receive('sid-1', 'Stop', {});
    h.deps.terminalInput('直して'); h.deps.terminalInput('\r'); // 送信（知らせはまだ）
    h.deps.terminalInput('@sr'); h.deps.terminalInput('\r'); // 補完を選ぶだけの Enter
    h.agent.receive('sid-1', 'UserPromptSubmit', {}); // 遅れて 1 回目の知らせ
    await h.create();
    h.agent.receive('sid-1', 'Stop', {}); h.requests.onAgentEvent();
    expect(h.pasted).toHaveLength(1);
    h.fire(SUBMIT_DELAY_MS);
    expect(h.written).toEqual([]);
    expect(h.requests.view('p1')).toMatchObject({ action: 'pasted', reason: 'input-dirty' });
  });
});

describe('編集指示の依頼: 依頼中の指示がなくなった時の見え方', () => {
  const setStatus = (h: ReturnType<typeof harness>, noteId: string, status: 'ai-done' | 'open', summary?: string) => {
    const state = h.sequence.inspect(h.dir, '', true), note = state.document.editNotes!.find(item => item.id === noteId)!;
    h.sequence.execute(h.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: `ai-${noteId}-${state.document.revision}`,
      command: { type: 'set-edit-note-status', noteId, status, requestId: 'enr-1', version: note.version, ...(summary ? { summary } : {}) } });
  };
  it('AI が対応済み・理由つきの open で全部返したら「すべて返ってきました」', async () => {
    const h = harness(); idle(h);
    await h.settle();
    const [first, second, third] = h.notes().map(note => note.id);
    setStatus(h, first!, 'ai-done', '直しました'); setStatus(h, second!, 'ai-done', '直しました'); setStatus(h, third!, 'open', '位置が特定できません');
    expect(h.requests.view('p1')).toMatchObject({ state: 'done', remaining: 0, message: '依頼した指示はすべて返ってきました' });
  });
  it('依頼の直後に元に戻した時は「すべて返ってきました」にしない', async () => {
    const h = harness(); idle(h);
    await h.settle();
    const state = h.sequence.inspect(h.dir, '', true);
    h.sequence.execute(h.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: 'undo-request', command: { type: 'undo' } });
    expect(allOpen(h)).toBe(true);
    expect(h.requests.view('p1')).toMatchObject({ state: 'reverted', remaining: 0, message: '依頼した指示は、元に戻されたか書き直されました' });
  });
  it('依頼した指示を全部書き直した時も「すべて返ってきました」にしない', async () => {
    const h = harness(); idle(h);
    await h.settle();
    for (const note of h.notes()) {
      const state = h.sequence.inspect(h.dir, '', true);
      h.sequence.execute(h.dir, { sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: `rewrite-${note.id}`,
        command: { type: 'update-edit-note', noteId: note.id, text: `${note.text}（書き直し）`, at: AT } });
    }
    expect(h.requests.view('p1')).toMatchObject({ state: 'reverted', remaining: 0, message: '依頼した指示は、元に戻されたか書き直されました' });
  });
});

describe('依頼の本文の AI の指定', () => {
  const body = (tool: unknown) => ({ projectId: 'p1', editNotes: { sessionId: 's1', expectedRevision: 0, noteIds: ['n1'] }, tool });
  it('許可リストの 3 つ（claude・codex・antigravity）だけを通す', () => {
    for (const tool of ['claude', 'codex', 'antigravity']) expect(editNoteRequestBodySchema.safeParse(body(tool)).success).toBe(true);
    for (const tool of ['agy', 'gemini', '']) expect(editNoteRequestBodySchema.safeParse(body(tool)).success).toBe(false);
  });
});
