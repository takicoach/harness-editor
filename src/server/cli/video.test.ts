// mcp/editorTools.errorContract.test.ts・editorTools.imports.test.ts・editorTools.pagination.test.ts の検査を、/api/cli の video の命令で見る。
// CLI の失敗の形は { error: { code, message, retryable, recovery, identifiers? } }（api.ts の sendFailure）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_IMPORT_BATCH_ITEMS } from '../../shared/importBatches';
import type { PublicEditorOperation } from '../../shared/editorOperations';
import { EDITOR_AGENT_CAPABILITIES } from '../editorAgentApi';
import { CLI_COMMANDS } from './commands';
import { startCliTestServer, type CliTestServer } from './testServer';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SequenceService } from '../sequence/service';
import { SequenceStore } from '../sequence/store';
import { EditorAgentService } from '../editorAgentService';
import { EditorOperationStore } from '../editorOperationStore';
import { createNativeEditorAgentAdapter } from '../nativeEditorAgentAdapter';
import { createEditorServerExecutor } from '../editorServerExecutor';
import { rational as r } from '../../core/sequence/time';

let cli: CliTestServer;
beforeEach(async () => { cli = await startCliTestServer(); });
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await cli.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const request = { schemaVersion: 1, operationId: 'op-1', projectId: 'project-1', baseRevision: 'old',
  changes: [{ type: 'set_telop_text', elementId: 'telop-1', before: 'before', after: 'after',
    sourceFrameRange: { start: 0, end: 30 } }] };

describe('video の命令の失敗の形', () => {
  it('版競合を JSON で返し、同一要求の自動再送を禁止する', async () => {
    const asked = cli.requestProject('project-1');
    vi.spyOn(cli.service!, 'enqueue').mockImplementation(() => { throw new Error('REVISION_CONFLICT: 現在の版を取得してください'); });
    const result = await cli.call('video/apply', { args: { sessionId: 'session-1', request: asked }, input: request });
    expect(result.status).toBe(409);
    expect(result.json.error).toMatchObject({
      message: 'REVISION_CONFLICT: 現在の版を取得してください', code: 'REVISION_CONFLICT', retryable: false,
      recovery: { action: 'read_current_state' },
      identifiers: { projectId: 'project-1', sessionId: 'session-1', operationId: 'op-1' },
    });
  });

  it('STORE_BUSY だけは副作用前の失敗として同一要求の再送を案内する', async () => {
    // 記録の無い実行の中止は案件を名指ししないが、依頼の番号は要る。
    const asked = cli.requestProject('project-1');
    vi.spyOn(cli.service!, 'cancel').mockImplementation(() => { throw new Error('STORE_BUSY: 記録を保存中です'); });
    const result = await cli.call('video/cancel', { args: { runId: 'run-1', request: asked } });
    expect(result.json.error).toMatchObject({ code: 'STORE_BUSY', retryable: true,
      recovery: { action: 'retry_same_request' }, identifiers: { runId: 'run-1' } });
  });

  it('未知例外の内部情報を公開しない', async () => {
    vi.spyOn(cli.service!, 'read').mockImplementation(() => { throw new Error('/private/state.json sessionKey=secret'); });
    const result = await cli.call('video/read', { args: { sessionId: 'session-1' } });
    expect(result.status).toBe(500);
    expect(result.json.error).toMatchObject({ code: 'INTERNAL_EDITOR_ERROR', retryable: false,
      recovery: { action: 'contact_operator' }, identifiers: { sessionId: 'session-1' } });
    expect(JSON.stringify(result.json)).not.toMatch(/private|secret/);
  });
});

describe('video import の入力と失敗', () => {
  const importInput = (input: Record<string, unknown>) => ({ sessionId: 'w', projectId: 'case', operationId: 'op', placement: 'append-main', ...input });
  it('取り込み・取り消しの応答と失敗の形、入力の検査、能力一覧と命令の一致', async () => {
    const asked = cli.requestProject('case');
    const importMedia = vi.spyOn(cli.service!, 'importMedia').mockReturnValue({ batchId: 'imp-aaaaaaaaaaaaaaaaaaaa' } as never);
    vi.spyOn(cli.service!, 'cancelImport').mockImplementation(() => { throw new Error('IMPORT_FINISHED: 配置済みの取り込みです'); });
    expect(await cli.call('video/import', { args: { request: asked }, input: importInput({ paths: ['/Volumes/m/a.mp4'] }) })).toEqual({ status: 200, json: { batchId: 'imp-aaaaaaaaaaaaaaaaaaaa' } });
    const failed = await cli.call('video/import-cancel', { args: { projectId: 'case', batchId: 'imp-aaaaaaaaaaaaaaaaaaaa', request: asked } });
    expect(failed.status).toBe(409);
    expect(failed.json.error).toMatchObject({ code: 'IMPORT_FINISHED' });
    // 入力の検査（空のパス・知らない置き方・上限を超える数）。サービスは呼ばない。
    importMedia.mockClear();
    for (const input of [{ paths: [] }, { paths: ['/a.mp4'], placement: 'at-playhead' }, { paths: Array.from({ length: MAX_IMPORT_BATCH_ITEMS + 1 }, (_, i) => `/v/${i}.mp4`) }]) {
      const bad = await cli.call('video/import', { args: { request: asked }, input: importInput(input) });
      expect([bad.status, bad.json.error.code]).toEqual([400, 'INVALID_EDITOR_INPUT']);
    }
    expect(importMedia).not.toHaveBeenCalled();
    // video read の能力一覧に出す命令は、どれも harness-editor の命令として存在する。
    const names = new Set(CLI_COMMANDS.map(command => `harness-editor ${command.name}`));
    for (const tool of EDITOR_AGENT_CAPABILITIES.imports.tools) expect(names.has(tool), tool).toBe(true);
    importMedia.mockImplementation(() => { throw new Error('IMPORT_SPEED_REGISTERED: 速度を設定した案件では、まだメインに素材を足せません。'); });
    const speed = await cli.call('video/import', { args: { request: asked }, input: importInput({ paths: ['/Volumes/m/a.mp4'] }) });
    expect(speed.json.error).toMatchObject({ code: 'IMPORT_SPEED_REGISTERED', retryable: false, recovery: { action: 'fix_request' } });
    expect(EDITOR_AGENT_CAPABILITIES.imports).toMatchObject({ placement: ['append-main'], maxItemsPerBatch: MAX_IMPORT_BATCH_ITEMS });
  });

  it('--paths の , 区切りは複数のパスとして渡る', async () => {
    const asked = cli.requestProject('case');
    const importMedia = vi.spyOn(cli.service!, 'importMedia').mockReturnValue({ batchId: 'imp-b' } as never);
    expect((await cli.call('video/import', { args: { ...importInput({}), paths: '/v/a.mp4, /v/b.mp4', request: asked } })).status).toBe(200);
    expect(importMedia).toHaveBeenCalledWith('w', { projectId: 'case', operationId: 'op', placement: 'append-main', paths: ['/v/a.mp4', '/v/b.mp4'] });
  });
});

describe('一覧のページ分け', () => {
  it('取り込みの一覧は新しい順で、古い束が整理されても続きの位置を保つ', async () => {
    const views = Array.from({ length: 25 }, (_, index) => ({ batchId: `imp-${index.toString(16).padStart(20, '0')}`, createdAt: `2026-10-03T00:00:${String(index).padStart(2, '0')}.000Z` }));
    let current = views;
    const ids = (page: { batches: Array<{ batchId: string }> }) => page.batches.map(view => view.batchId), of = (list: typeof views) => list.map(view => view.batchId);
    vi.spyOn(cli.service!, 'importRuns').mockImplementation(((_projectId: string, batchId?: string) => (batchId ? [views[3]] : current)) as never);
    const runs = async (args: Record<string, unknown>) => (await cli.call('video/import-runs', { args: { projectId: 'case', ...args } })).json;
    expect((await runs({})).batches).toHaveLength(20);
    const first = await runs({ limit: '10' });
    expect(ids(first as never)).toEqual(of(views.slice(15).reverse()));
    expect(first).toMatchObject({ total: 25, nextCursor: expect.any(String) });
    current = views.slice(2); // 古い 2 件が整理された
    const second = await runs({ cursor: first.nextCursor, limit: '10' });
    expect(ids(second as never)).toEqual(of(views.slice(5, 15).reverse()));
    expect(second.total).toBe(23);
    const third = await runs({ cursor: second.nextCursor, limit: '10' });
    expect(ids(third as never)).toEqual(of(views.slice(2, 5).reverse()));
    expect(third.nextCursor).toBeNull();
    expect(await runs({ batchId: views[3]!.batchId })).toEqual([views[3]]);
    expect((await runs({ cursor: 'not-a-cursor' })).error).toMatchObject({ code: 'INVALID_PAGE' });
    const tooMany = await cli.call('video/import-runs', { args: { projectId: 'case', limit: '101' } });
    expect([tooMany.status, tooMany.json.error.code]).toEqual([400, 'INVALID_EDITOR_INPUT']);
  });

  it('video runs: 古い未確認の実行へ到達でき、runId 指定は正確な 1 件を返す', async () => {
    const operations = Array.from({ length: 21 }, (_, index) => ({
      runId: `run-${index}`, humanReview: index === 0 ? 'pending' : 'reviewed',
    })) as PublicEditorOperation[];
    vi.spyOn(cli.service!, 'list').mockReturnValue(operations as never);
    vi.spyOn(cli.service!, 'get').mockImplementation(((runId: string) => ({ runId })) as never);
    const runs = async (args: Record<string, unknown>) => (await cli.call('video/runs', { args })).json as { operations: PublicEditorOperation[]; nextOffset: number | null };
    const first = await runs({ projectId: 'video' });
    expect(first.operations).toHaveLength(20);
    expect(first.nextOffset).toBe(1);
    expect(await runs({ projectId: 'video', offset: '0', limit: '20' })).toEqual(first);
    const older = await runs({ projectId: 'video', offset: String(first.nextOffset) });
    expect(older.operations.map(operation => operation.runId)).toEqual(['run-0']);
    expect(await runs({ runId: 'run-0' })).toEqual({ runId: 'run-0' });
  });
});

describe('--project で案件を示す（画面を開いていない案件へ、サーバーが担当として入れる。計画 multi-project-ai の M2）', () => {
  /** 一時フォルダの案件 case（新しい形式・字幕 1 つ）と、画面の無い本物の編集サービスを受け口に付ける。 */
  const attach = () => {
    const root = mkdtempSync(join(tmpdir(), 'he-cli-project-')); roots.push(root);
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
    const saved = () => new SequenceStore(join(root, 'case')).load()!;
    const edit = (revision: string, projectId = 'case') => ({ schemaVersion: 1, projectId, operationId: `op-${Math.random().toString(36).slice(2)}`, baseRevision: revision, changes: [],
      sequence: { documentId: 'document', commands: [{ type: 'ripple-delete', startFrame: 30, endFrame: 60 }] } });
    return { service, saved, edit };
  };
  it('配置の3命令は案件名の空白を保持し、作業IDの前後空白を同じ規則で扱う',async()=>{
    const {service}=attach();const args={project:'case ',workId:' w ',request:cli.requestProject('case ')};
    expect((await cli.call('video/work-start',{args,input:[{name:'配置',total:1}]})).json).toMatchObject({projectId:'case ',id:'w'});
    expect(service.workStatus('case','w')).toBeNull();
    expect(service.workStatus('case ',' w ')?.id).toBe('w');
    expect((await cli.call('video/work-status',{args:{project:'case ',workId:' w '}})).json.work.id).toBe('w');
    expect((await cli.call('video/work-stop',{args})).json.status).toBe('stopped');
  });
  it('配置作業をCLIから宣言し、保存・照会・停止を案件に結びつける',async()=>{
    attach(); const args={project:'case',workId:'w',request:cli.requestProject('case')};
    const stages=[{name:'配置中',total:2}];
    expect((await cli.call('video/work-start',{args,input:stages})).json).toMatchObject({status:'running',done:0});
    const baseRevision=(await cli.call('video/read',{args:{project:'case'}})).json.revision;
    const request={schemaVersion:1,operationId:'first',projectId:'case',baseRevision,changes:[],work:{id:'w',stage:'配置中'},
      sequence:{documentId:'document',commands:[{type:'insert-caption',trackId:'text',startFrame:120,durationFrames:2,text:'字幕'}]}};
    expect((await cli.call('video/apply',{args:{project:'case',request:args.request},input:request})).json.phase).toBe('saved');
    expect((await cli.call('video/work-status',{args:{project:'case',workId:'w'}})).json.work.done).toBe(1);
    expect((await cli.call('video/work-stop',{args})).json).toMatchObject({status:'stopped',done:1});
  });
  it('画面の無い案件を --project だけで読み、検証し、適用して保存する（runs で saved を確かめられる）', async () => {
    const { saved, edit } = attach(), asked = cli.requestProject('case');
    const read = await cli.call('video/read', { args: { project: 'case' } });
    expect(read.json).toMatchObject({ executor: 'server', projectId: 'case', total: 1 });
    const checked = await cli.call('video/validate', { args: { project: 'case' }, input: edit(read.json.revision) });
    expect(checked.json).toMatchObject({ valid: true, executor: 'server' });
    expect(saved().savedRevision).toBe(0);
    const applied = await cli.call('video/apply', { args: { project: 'case', request: asked }, input: edit(read.json.revision) });
    expect(applied.json).toMatchObject({ phase: 'saved', sessionId: 'server:executor' });
    expect([saved().savedRevision, saved().document.sequenceEndFrame]).toEqual([1, 90]);
    expect((await cli.call('video/runs', { args: { project: 'case', runId: applied.json.runId } })).json).toMatchObject({ runId: applied.json.runId, phase: 'saved' });
    expect((await cli.call('video/runs', { args: { project: 'case' } })).json.operations).toHaveLength(1);
  });
  it('依頼の案件・--project・画面の案件・本文の projectId が食い違えば、文書を変えずに断る。どちらも無ければ断る', async () => {
    const { service, saved, edit } = attach(), asked = cli.requestProject('case');
    const revision = (await cli.call('video/read', { args: { project: 'case' } })).json.revision as string;
    const before = saved().contentHash;
    const otherProject = await cli.call('video/apply', { args: { project: 'other', request: asked }, input: edit(revision, 'other') });
    expect(otherProject.json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    const body = await cli.call('video/apply', { args: { project: 'case', request: asked }, input: edit(revision, 'other') });
    expect([body.status, body.json.error.code]).toEqual([400, 'TARGET_MISMATCH']);
    service.heartbeat({ sessionId: 'browser', sessionKey: 'k'.repeat(32), sequence: 1, snapshot: { status: 'loading', projectId: 'other' } });
    const screen = await cli.call('video/apply', { args: { project: 'case', sessionId: 'browser', request: asked }, input: edit(revision) });
    expect(screen.json.error.code).toBe('TARGET_MISMATCH');
    const none = await cli.call('video/apply', { args: { request: asked }, input: edit(revision) });
    expect(none.json.error.code).toBe('TARGET_REQUIRED');
    const runs = await cli.call('video/runs', { args: { project: 'case', projectId: 'other' } });
    expect(runs.json.error.code).toBe('TARGET_MISMATCH');
    expect(saved().contentHash).toBe(before);
    expect(service.list()).toEqual([]);
  });
  it('video cancel --project は、実行の記録の案件と合わなければ断る', async () => {
    const { edit } = attach(), asked = cli.requestProject('case');
    const revision = (await cli.call('video/read', { args: { project: 'case' } })).json.revision as string;
    const run = (await cli.call('video/apply', { args: { project: 'case', request: asked }, input: edit(revision) })).json;
    expect((await cli.call('video/cancel', { args: { runId: run.runId, project: 'other', request: asked } })).json.error.code).toBe('TARGET_MISMATCH');
    expect((await cli.call('video/cancel', { args: { runId: run.runId, project: 'case', request: asked } })).json).toMatchObject({ runId: run.runId, phase: 'saved' });
  });
});
