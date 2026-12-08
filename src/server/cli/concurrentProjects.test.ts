// 束 D1（O15 同時進行の守り）: 1 本の端末で 2 つの案件の依頼が同時に開いていても、
// それぞれの書き込みは依頼の案件にだけ、1 回ずつ入る。依頼と書き込み先が食い違えば、保存の直前でも止めて知らせる。
// 本物の /api/cli・依頼の台帳・EditorAgentService・サーバーが担当の適用（SequenceService と一時フォルダの案件）を使う。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SequenceService } from '../sequence/service';
import { SequenceStore } from '../sequence/store';
import { EditorAgentService } from '../editorAgentService';
import { EditorOperationStore } from '../editorOperationStore';
import { createNativeEditorAgentAdapter } from '../nativeEditorAgentAdapter';
import { createEditorServerExecutor } from '../editorServerExecutor';
import { sequenceEditorRevision, sequenceEditorTargets } from '../../core/sequence/editorCommands';
import { rational as r } from '../../core/sequence/time';
import { startCliTestServer, type CliTestServer } from './testServer';

let cli: CliTestServer;
const roots: string[] = [];
beforeEach(async () => { cli = await startCliTestServer({ snapshot: null }); });
afterEach(async () => { await cli.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** 案件 case と other（どちらも新しい形式・字幕 1 つ）と、サーバーが担当になれる EditorAgentService。 */
function attach() {
  const root = mkdtempSync(join(tmpdir(), 'he-cli-concurrent-')); roots.push(root);
  for (const id of ['case', 'other']) {
    const directory = join(root, id); mkdirSync(directory);
    new SequenceStore(directory).save({ executionId: 'initial', expectedSavedRevision: null, document: { schemaVersion: 2, id: 'document', name: id, revision: 0, fps: r(30),
      resolution: { width: 320, height: 180 }, sequenceEndFrame: 120, background: '#000', assets: [], tracks: [{ id: 'text', name: '字幕', kind: 'visual', enabled: true }],
      clips: [{ id: 'caption', name: '字幕', trackId: 'text', startFrame: 0, durationFrames: 120, clock: { offset: r(0), rate: r(1), duration: r(120) },
        content: { kind: 'telop', data: { text: '元の字幕' } } }], transcripts: [], transitions: [], ducking: { enabled: false, strength: 'mid' } } });
  }
  const sessions = new SequenceService(), native = createNativeEditorAgentAdapter(root, sessions);
  const service = new EditorAgentService(new EditorOperationStore(join(root, 'runs.json'), 'instance-a'), () => {}, Date.now, 15000, undefined, undefined, native, undefined,
    createEditorServerExecutor(root, sessions, native));
  cli.service = service;
  const saved = (id: string) => new SequenceStore(join(root, id)).load()!;
  const revision = (id: string) => { const state = sessions.open(join(root, id)); return sequenceEditorRevision(state.sessionId, state.document.revision); };
  /** 案件 id の区間 [start, end) を詰める編集案。operationId を渡すと再送になる。 */
  const cut = (id: string, start: number, end: number, operationId = `op-${id}-${Math.random().toString(36).slice(2)}`) => ({ schemaVersion: 1, projectId: id, operationId,
    baseRevision: revision(id), changes: [], sequence: { documentId: 'document', commands: [{ type: 'ripple-delete', startFrame: start, endFrame: end }] } });
  /** 案件 id の編集画面を開いた（画面が担当になる）。 */
  const openScreen = (id: string) => { const state = sessions.open(join(root, id));
    service.heartbeat({ sessionId: 'browser', sessionKey: 'k'.repeat(32), sequence: 1, snapshot: { status: 'ready', projectId: id, documentFormat: 'sequence-v2',
      revision: sequenceEditorRevision(state.sessionId, state.document.revision), dirty: false, saving: false, humanBusy: false,
      scriptEditingHash: state.savedContentHash, elements: sequenceEditorTargets(state.document) } }); };
  return { service, saved, cut, openScreen };
}

describe('A の依頼の作業中に B の依頼を始める（O15 の合格の条件）', () => {
  it('両方が正しい案件に 1 回ずつ保存され、A の依頼は B を始めても閉じない', async () => {
    const { saved, cut } = attach();
    const a = cli.requestProject('case');
    // A の作業の 1 手目（読む）の後に、利用者が B を開いて頼んだ。
    expect((await cli.call('video/read', { args: { project: 'case' } })).status).toBe(200);
    const b = cli.requestProject('other');
    expect(cli.requests.get(a)?.state).toBe('open');
    expect(cli.requests.openCount()).toBe(2);
    const appliedA = await cli.call('video/apply', { args: { project: 'case', request: a }, input: cut('case', 30, 60) });
    const appliedB = await cli.call('video/apply', { args: { project: 'other', request: b }, input: cut('other', 0, 20) });
    expect(appliedA.json).toMatchObject({ phase: 'saved' });
    expect(appliedB.json).toMatchObject({ phase: 'saved' });
    expect([saved('case').savedRevision, saved('case').document.sequenceEndFrame]).toEqual([1, 90]);
    expect([saved('other').savedRevision, saved('other').document.sequenceEndFrame]).toEqual([1, 100]);
    // 台帳は依頼ごとに、自分の案件へ入った実行だけを持つ（作業の一覧が案件ごとに数える元）。
    expect(cli.requests.get(a)?.runs).toEqual([appliedA.json.runId]);
    expect(cli.requests.get(b)?.runs).toEqual([appliedB.json.runId]);
  });
});

describe('A への依頼の書き込みが B に向いたら止める', () => {
  it('--project が B なら断り、B を変えず、A の依頼に「止めた」記録を残す', async () => {
    const { saved, cut } = attach();
    const a = cli.requestProject('case');
    cli.requestProject('other');
    const before = saved('other').contentHash;
    const denied = await cli.call('video/apply', { args: { project: 'other', request: a }, input: cut('other', 0, 20) });
    expect(denied.json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(saved('other').contentHash).toBe(before);
    expect(cli.requests.get(a)?.blocked).toMatchObject({ targetProjectId: 'other' });
    expect(cli.requests.get(a)?.runs).toEqual([]);
  });
  it('名指しは A でも、実際の書き込み先（開いている画面）が B なら、適用の直前で同じ断り方で止める', async () => {
    const { saved, cut, openScreen, service } = attach();
    const a = cli.requestProject('case');
    openScreen('other');
    const before = saved('other').contentHash;
    // 本文の projectId は A のまま、--sessionId で B を開いている画面を指した（受け口の照合は本文の案件 A で通る）。
    const denied = await cli.call('video/apply', { args: { sessionId: 'browser', request: a }, input: cut('case', 30, 60) });
    expect(denied.json.error).toMatchObject({ code: 'REQUEST_PROJECT_MISMATCH', recovery: { action: 'fix_request' } });
    expect(saved('other').contentHash).toBe(before);
    expect(service.list()).toEqual([]);
    expect(cli.requests.get(a)?.blocked).toMatchObject({ targetProjectId: 'other' });
  });
});

describe('起動し直し・再送で二重に入らない', () => {
  it('同じ operationId の再送は前の結果を返し、保存は 1 回だけ。台帳の実行も 1 件', async () => {
    const { saved, cut } = attach();
    const a = cli.requestProject('case');
    const edit = cut('case', 30, 60, 'op-resend');
    const first = await cli.call('video/apply', { args: { project: 'case', request: a }, input: edit });
    const again = await cli.call('video/apply', { args: { project: 'case', request: a }, input: edit });
    expect(again.json.runId).toBe(first.json.runId);
    expect([saved('case').savedRevision, saved('case').document.sequenceEndFrame]).toEqual([1, 90]);
    expect(cli.requests.get(a)?.runs).toEqual([first.json.runId]);
  });
  it('端末を起動し直したら、前の AI の依頼では書けない（新しい AI が受けていない番号で入れ直さない）', async () => {
    const { saved, cut } = attach();
    const a = cli.requestProject('case');
    cli.requests.startGeneration('terminal-2');
    const before = saved('case').contentHash;
    const denied = await cli.call('video/apply', { args: { project: 'case', request: a }, input: cut('case', 30, 60) });
    expect(denied.json.error.code).toBe('REQUEST_CLOSED');
    expect(saved('case').contentHash).toBe(before);
    expect(cli.requests.get(a)).toMatchObject({ state: 'cancelled', runs: [] });
  });
});
