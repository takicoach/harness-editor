// mcp/aiTabGuard.test.ts の検査を、harness-editor コマンドの受け口（/api/cli）で見る。
// CLI には「AI タブ以外の接続」が無い（合言葉なしは全部断る）ので、「外の接続は守りを通らない」は写さず「合言葉なしは断る」を見る。
// 2026-11-17: 書き込みの照合は「依頼した時点の案件」から「依頼 1 件の番号（--request）」に変わった（設計 3.1）。
import { editNotesAvailable } from '../optionalEditNotes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliLastSeen } from './api';
import type { CliContext } from './commands';
import { CLI_TEST_SNAPSHOT, cliTestRequest as request, cliTestScreen as screen, startCliTestServer, type CliTestServer } from './testServer';

let cli: CliTestServer;
const slides = { cancel: vi.fn((): unknown => ({ ok: true })) };
beforeEach(async () => {
  slides.cancel.mockClear();
  cli = await startCliTestServer({ slides: slides as unknown as CliContext['slides'] });
});
afterEach(async () => { vi.restoreAllMocks(); await cli.close(); });

const apply = (projectId: string, asked: string | undefined, body: Record<string, unknown> = request(projectId)) =>
  cli.call('video/apply', { args: { sessionId: 'window', ...(asked === undefined ? {} : { request: asked }) }, input: body });

describe('合言葉の確かめ', () => {
  it('合言葉の通った要求だけを AI の呼び出しとして最終通信時刻を残す。合言葉なし・違う合言葉は断る', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    const asked = cli.requestProject('a');
    expect(cliLastSeen()).toBeNull();
    expect((await apply('a', asked)).status).toBe(200);
    expect(cliLastSeen()).toEqual(expect.any(Number));
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
  it('合言葉なしの書き込みは、依頼の番号が正しくても断り、サービスを呼ばない', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    const asked = cli.requestProject('a');
    const result = await cli.call('video/apply', { args: { sessionId: 'window', request: asked }, input: request('a') }, null);
    expect([result.status, result.json.error.code]).toEqual([401, 'TOKEN_REQUIRED']);
    expect(enqueue).not.toHaveBeenCalled();
    expect(cliLastSeen()).toBeNull();
  });
});

describe('video apply の依頼の照合', () => {
  it('依頼の番号が無ければ断り、サービスを呼ばない', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    cli.requestProject('a');
    const result = await apply('a', undefined);
    expect([result.status, result.json.error.code]).toEqual([409, 'REQUEST_REQUIRED']);
    // 動画の命令の断りは、ほかの失敗と同じ形（直し方の種類と文・やり直せるか）で返す。
    expect(result.json.error).toMatchObject({ retryable: false, recovery: { action: 'fix_request', message: expect.stringContaining('--request') } });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('依頼の番号の案件には、利用者が別の案件へ移った後も書ける。別の案件へは書けない。同じ案件のモードの移動は通す', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    cli.focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    const asked = cli.requests.create({ projectId: 'a', projectName: '名前-a', mode: 'video', source: 'terminal', handed: true }).id;
    cli.focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('a', 'thumbnail') });
    expect((await apply('a', asked)).status).toBe(200);
    cli.focus.beat({ pageId: 'page-aaaa', seq: 3, screen: screen('b') });
    expect((await apply('a', asked)).status).toBe(200);
    const other = await apply('b', asked);
    expect([other.status, other.json.error.code]).toEqual([409, 'REQUEST_PROJECT_MISMATCH']);
    expect(other.json.error.message).toContain('名前-a');
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
  it('A・B の両方に依頼がある時、A の番号で B へは書けない。B の番号なら B へ書ける', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    const forA = cli.requestProject('a'), forB = cli.requestProject('b');
    const crossed = await apply('b', forA);
    expect([crossed.status, crossed.json.error.code]).toEqual([409, 'REQUEST_PROJECT_MISMATCH']);
    expect(enqueue).not.toHaveBeenCalled();
    // B を開いている画面へ B の番号で送れば通る（A を開いている画面 window へ B を送ると、適用の直前の照合で止まる。束 D1）。
    cli.service!.heartbeat({ sessionId: 'window-b', sessionKey: 't'.repeat(32), sequence: 1, snapshot: { ...CLI_TEST_SNAPSHOT, projectId: 'b' } });
    expect((await apply('b', forB)).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect((await cli.call('video/apply', { args: { sessionId: 'window-b', request: forB }, input: request('b') })).status).toBe(200);
    expect((await apply('a', forA)).status).toBe(200);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
  it('編集指示の「対応済み」（set-edit-note-status）も依頼の番号の案件にしか書けない', async () => {
    const enqueue = vi.spyOn(cli.service!, 'enqueue').mockReturnValue({ runId: 'run-x' } as never);
    const asked = cli.requestProject('a');
    const note = { type: 'set-edit-note-status', noteId: 'note-1', requestId: 'enr-1', version: 1, status: 'ai-done', summary: '直しました' };
    const body = (projectId: string) => ({ ...request(projectId), changes: [], sequence: { documentId: 'sequence', commands: [note] } });
    const same = await apply('a', asked, body('a'));
    if (editNotesAvailable()) expect(same.status).toBe(200);
    else expect([same.status, same.json.error.code]).toEqual([404, 'EDIT_NOTES_UNAVAILABLE']);
    const other = await apply('b', asked, body('b'));
    expect([other.status, other.json.error.code]).toEqual([409, 'REQUEST_PROJECT_MISMATCH']);
    expect(enqueue).toHaveBeenCalledTimes(editNotesAvailable() ? 1 : 0);
  });
});

describe('video import の依頼の照合（取り込みも動画への書き込み）', () => {
  const importMedia = (projectId: string, asked?: string) => cli.call('video/import', { args: { sessionId: 'window', projectId, operationId: `op-${projectId}`, placement: 'append-main',
    ...(asked === undefined ? {} : { request: asked }) }, input: { paths: ['/Volumes/m/a.mp4'] } });
  it('依頼の番号の案件にだけ取り込める（番号なし・別の案件は断る）', async () => {
    const importMediaSpy = vi.spyOn(cli.service!, 'importMedia').mockReturnValue({ batchId: 'imp-x' } as never);
    expect((await importMedia('a')).json.error.code).toBe('REQUEST_REQUIRED');
    expect(importMediaSpy).not.toHaveBeenCalled();
    const asked = cli.requestProject('a');
    expect(await importMedia('a', asked)).toMatchObject({ status: 200, json: { batchId: 'imp-x' } });
    expect((await importMedia('b', asked)).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(importMediaSpy).toHaveBeenCalledTimes(1);
  });
});

describe('中止の命令の依頼の照合（中止も状態を変える書き込み）', () => {
  const slidesArgs = (projectId: string, asked?: string) => ({ projectId, documentId: `doc-${projectId}`, sessionId: 's1', expectedRevision: '0', operationId: `stop-${projectId}`, runId: 'run-1',
    ...(asked === undefined ? {} : { request: asked }) });

  it('slides cancel: 依頼の番号の案件だけ中止できる', async () => {
    expect((await cli.call('slides/cancel', { args: slidesArgs('a') })).json.error.code).toBe('REQUEST_REQUIRED');
    const asked = cli.requestProject('a');
    expect((await cli.call('slides/cancel', { args: slidesArgs('a', asked) })).status).toBe(200);
    expect((await cli.call('slides/cancel', { args: slidesArgs('b', asked) })).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(slides.cancel).toHaveBeenCalledTimes(1);
  });
  it('video import-cancel: 別の案件の取り込みの束は中止できない', async () => {
    const cancel = vi.spyOn(cli.service!, 'cancelImport').mockReturnValue({ ok: true } as never);
    const asked = cli.requestProject('a');
    expect((await cli.call('video/import-cancel', { args: { projectId: 'a', batchId: 'imp-a', request: asked } })).status).toBe(200);
    expect((await cli.call('video/import-cancel', { args: { projectId: 'b', batchId: 'imp-b', request: asked } })).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('video cancel: 編集の実行 ID から案件を引き、別の案件の編集は止められない', async () => {
    vi.spyOn(cli.service!, 'get').mockImplementation((runId: string) => ({ runId, request: { projectId: runId === 'run-a' ? 'a' : 'b' } }) as never);
    const cancel = vi.spyOn(cli.service!, 'cancel').mockReturnValue({ ok: true } as never);
    const asked = cli.requestProject('a');
    expect((await cli.call('video/cancel', { args: { runId: 'run-a', request: asked } })).status).toBe(200);
    expect((await cli.call('video/cancel', { args: { runId: 'run-b', request: asked } })).json.error.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
