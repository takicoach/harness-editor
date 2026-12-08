import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorAgentService } from './editorAgentService';
import { EditorOperationStore } from './editorOperationStore';
import { handleEditorAgentApi } from './editorAgentApi';
import { HttpError, sendJson } from './http';
import { startCliTestServer, type CliTestServer } from './cli/testServer';

let directory: string;
let server: Server;
let base: string;
let service: EditorAgentService;
const snapshot = { status: 'ready', projectId: 'a', revision: 'r1', dirty: false, saving: false, humanBusy: false,
  elements: [{ id: 'caption', text: 'before', sourceFrameRange: { start: 0, end: 90 } }] };
const request = { schemaVersion: 1, projectId: 'a', operationId: 'audit-operation', baseRevision: 'r1',
  changes: [{ type: 'set_telop_text', elementId: 'caption', before: 'before', after: 'after', sourceFrameRange: { start: 0, end: 90 } }] };

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'editor-error-audit-'));
  service = new EditorAgentService(new EditorOperationStore(join(directory, 'runs.json'), 'instance-a'), () => {});
  service.heartbeat({ sessionId: 'window', sessionKey: 's'.repeat(32), sequence: 1, snapshot });
  server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url!, 'http://localhost');
      await handleEditorAgentApi(req, res, url, service);
    })().catch((error: unknown) => {
      if (!res.headersSent) sendJson(res, error instanceof HttpError ? error.status : 500,
        { error: error instanceof Error ? error.message : String(error) });
      else if (!res.writableEnded) res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server) await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  if (directory) rmSync(directory, { recursive: true, force: true });
});

const post = (route: string, body: unknown) => fetch(base + '/api/editor/' + route,
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('公開エラー契約の独立HTTP監査', () => {
  it.each(['', '{invalid'])('HTTPの空・不正JSONは入力修正へ案内する (%j)', async (body) => {
    const response = await fetch(base + '/api/editor/operations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_EDITOR_INPUT', retryable: false,
      recovery: { action: 'fix_request' } });
    expect(service.operations.list()).toEqual([]);
  });
});

// HTTP の受け口と harness-editor コマンドの受け口（/api/cli）で、公開する失敗の形がそろう事を見る。
// CLI の受け口は別のサーバーで立て、編集のサービスは上の beforeEach が作った service を共有する（HTTP と同じ記録を見る）。
describe('公開エラー契約の独立HTTP/CLI監査', () => {
  let cli: CliTestServer, asked = '';
  beforeEach(async () => {
    cli = await startCliTestServer({ snapshot: null });
    cli.service = service;
    // 書き込みの命令は依頼の番号（--request）で照合する。案件 a の依頼を作り、その番号で送る。
    asked = cli.requestProject('a');
  });
  afterEach(async () => { await cli.close(); });
  const cliError = (result: { json: Record<string, any> }) => result.json.error as Record<string, any>;

  it('初回offset=0は最新履歴を返し、返却cursorは追記後も同じ古い範囲を指す（CLI）', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 25; index += 1) {
      const receipt = service.operations.enqueue({ ...request, operationId: `page-${index}` });
      ids.push(receipt.runId);
      service.cancel(receipt.runId);
    }
    const initial = await cli.call('video/runs', { args: { projectId: 'a', offset: '0', limit: '10' } });
    expect(initial.status).toBe(200);
    expect(initial.json.operations.map((operation: { runId: string }) => operation.runId)).toEqual(ids.slice(15).reverse());
    expect(initial.json.nextOffset).toBe(15);
    const http = await fetch(base + '/api/editor/operations?projectId=a&offset=0&limit=10');
    expect(await http.json()).toEqual(initial.json);
    const appended = service.operations.enqueue({ ...request, operationId: 'page-new' });
    service.cancel(appended.runId);
    const second = await cli.call('video/runs', { args: { projectId: 'a', offset: String(initial.json.nextOffset), limit: '10' } });
    expect(second.json.operations.map((operation: { runId: string }) => operation.runId)).toEqual(ids.slice(5, 15).reverse());
    const last = await cli.call('video/runs', { args: { projectId: 'a', offset: String(second.json.nextOffset), limit: '10' } });
    expect(last.json.operations.map((operation: { runId: string }) => operation.runId)).toEqual(ids.slice(0, 5).reverse());
    expect(last.json.nextOffset).toBeNull();
    expect(last.json.total).toBe(26);
  });

  it('入力の決まりで断る不正引数も共通codeを返し、サービスを実行しない（CLI）', async () => {
    const enqueue = vi.spyOn(service, 'enqueue');
    const result = await cli.call('video/apply', { args: { sessionId: 'window' }, input: {} });
    expect(result.status).toBe(400);
    expect(cliError(result)).toMatchObject({ code: 'INVALID_EDITOR_INPUT', retryable: false, recovery: { action: 'fix_request' } });
    expect(enqueue).not.toHaveBeenCalled();
    expect(service.operations.list()).toEqual([]);
  });

  it('版衝突はHTTPとCLIで同じcodeと再取得案内を返し、再送で適用しない', async () => {
    const stale = { sessionId: 'window', request: { ...request, baseRevision: 'stale' } };
    const http = await post('operations', stale);
    const body = await http.json();
    const result = await cli.call('video/apply', { args: { sessionId: 'window', request: asked }, input: stale.request });
    expect(http.status).toBe(409);
    expect(result.status).toBe(409);
    for (const item of [body, cliError(result)]) {
      expect(item).toMatchObject({ code: 'REVISION_CONFLICT', retryable: false,
        recovery: { action: 'read_current_state' }, identifiers: { projectId: 'a', operationId: request.operationId } });
    }
    expect(service.operations.list()).toEqual([]);
  });

  it('同じ操作IDの本文変更は案を直すエラーで、新しい実行を増やさない（CLI）', async () => {
    const original = service.enqueue('window', request);
    const result = await cli.call('video/apply', { args: { sessionId: 'window', request: asked }, input: {
      ...request, changes: [{ ...request.changes[0], after: 'different' }],
    } });
    expect(result.status).toBe(409);
    const error = cliError(result);
    expect(error.code).toBe('OPERATION_CONFLICT');
    expect(error.retryable).toBe(false);
    expect(error.recovery.action).not.toBe('retry_same_request');
    expect(service.operations.list()).toHaveLength(1);
    expect(service.operations.get(original.runId).request.changes[0]!.after).toBe('after');
  });

  it('予期しない内部例外はパス・鍵文字列を返さず、500と再送不可を維持（HTTP と CLI）', async () => {
    const privateText = 'disk read /Users/x/keys.env token=DO_NOT_EXPOSE';
    vi.spyOn(service, 'read').mockImplementation(() => { throw new Error(privateText); });
    const http = await fetch(base + '/api/editor/snapshot?sessionId=window');
    const body = await http.json();
    const result = await cli.call('video/read', { args: { sessionId: 'window' } });
    expect(http.status).toBe(500);
    expect(result.status).toBe(500);
    for (const item of [body, cliError(result)]) {
      expect(typeof item.code).toBe('string');
      expect(item.retryable).toBe(false);
      expect(item.recovery.action).toBe('contact_operator');
      expect(JSON.stringify(item)).not.toMatch(/Users|keys\.env|DO_NOT_EXPOSE/);
    }
  });

  it.each(['STORE_BUSY', 'SAVE_RESULT_UNKNOWN', 'RESULT_UNKNOWN', 'CHECKPOINT_CONFLICT'])('failed receiptの%sから実行不能な再送・再開確認を勧めない（CLI）', async (code) => {
    const run = service.enqueue('window', request);
    const claim = service.operations.get(run.runId).claim!;
    service.acknowledge('window', 's'.repeat(32), run.runId, claim.token,
      { phase: 'failed', revision: null, code, applied: false, saved: false });
    const { json: body } = await cli.call('video/runs', { args: { runId: run.runId } });
    expect(body.phase).toBe('failed');
    expect(body.errorDetail.retryable).toBe(false);
    expect(body.errorDetail.recovery.action).not.toBe('retry_same_request');
    expect(body.errorDetail.recovery.action).not.toBe('reconcile_result');
    expect(() => service.prepareReconciliation('window', run.runId)).toThrow(/^REVIEW_NOT_REQUIRED:/);
    expect(service.enqueue('window', request).runId).toBe(run.runId);
    expect(service.operations.list()).toHaveLength(1);
  });

  it('再起動後の結果不明は読取成功でも実行成功にせず、確認して再開へ案内（HTTP と CLI）', async () => {
    const original = service.enqueue('window', request);
    const restarted = new EditorOperationStore(join(directory, 'runs.json'), 'instance-b');
    restarted.recoverInterrupted();
    service = new EditorAgentService(restarted, () => {});
    cli.service = service;
    const http = await fetch(base + '/api/editor/operation?runId=' + original.runId);
    const body = await http.json();
    const result = await cli.call('video/runs', { args: { runId: original.runId } });
    expect(http.status).toBe(200);
    expect(result.status).toBe(200);
    for (const item of [body, result.json]) {
      expect(item.phase).toBe('unknown');
      expect(item.confirmed.saved).toBe(false);
      expect(item.humanReview).toBe('pending');
      expect(item.errorDetail).toMatchObject({ retryable: false, recovery: { action: 'reconcile_result' } });
    }
    expect(service.operations.list()).toHaveLength(1);
  });
});
