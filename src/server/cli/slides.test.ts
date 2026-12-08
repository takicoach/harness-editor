// slides/mcpTools.test.ts の検査を、本物の SlidesAgent をつないだ /api/cli の slides の命令で見る。
// 数の引数は文字で渡す（harness-editor コマンドは --名前 値 を文字で送る）。
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SLIDES_OUTLINE_SCHEMA } from '../../core/slides/contract';
import { pageBody, scriptText } from '../../core/slides/fixtures';
import { SlidesAgent } from '../slides/agent';
import { createSlidesProject } from '../slides/projects';
import { SlidesService } from '../slides/service';
import { SlidesStore } from '../slides/store';
import { startCliTestServer, type CliTestServer } from './testServer';

type Json = { [key: string]: any };
const roots: string[] = [];
let cli: CliTestServer | undefined;
afterEach(async () => {
  await cli?.close(); cli = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const text = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).map(([key, value]) => [key, typeof value === 'number' ? String(value) : value]));

async function connect(paragraphs = 0) {
  const root = mkdtempSync(join(tmpdir(), 'slides-cli-')); roots.push(root);
  createSlidesProject(root, '講義');
  const service = new SlidesService(), directory = join(root, '講義');
  cli = await startCliTestServer({ slides: new SlidesAgent(() => root, service) });
  if (paragraphs) {
    const opened = service.open(directory);
    service.execute(directory, { sessionId: opened.sessionId, expectedRevision: 0, executionId: 'script', command: { type: 'set-script', text: scriptText(paragraphs) } });
  }
  const server = cli;
  // AI は、頼まれた依頼の番号を書き込みに付けて送る。試験では直前に頼んだ依頼（requestProject）の番号を付ける（読む命令では捨てられる）。
  let asked: string | undefined;
  const requestProject = server.requestProject.bind(server);
  server.requestProject = (projectId, mode) => (asked = requestProject(projectId, mode));
  const call = async (path: string, args: Record<string, unknown>, input?: unknown) => {
    const result = await server.call(path, { args: text({ ...(asked === undefined ? {} : { request: asked }), ...args }), ...(input === undefined ? {} : { input }) });
    return { status: result.status, json: result.json as Json };
  };
  const fresh = async () => {
    const read = (await call('slides/read', { projectId: '講義' })).json;
    return { projectId: '講義', documentId: read.documentId as string, sessionId: read.sessionId as string, expectedRevision: read.revision as number };
  };
  return { cli: server, call, fresh, service, directory };
}

describe('slides の命令（本物の SlidesAgent）', () => {
  it('slides read は一覧と、文書 ID・セッション・版・段落（続きは offset）・レイアウトの入力型を返す', async () => {
    const { call } = await connect(150);
    expect((await call('slides/read', {})).json.projects.map((project: Json) => project.id)).toEqual(['講義']);
    const read = (await call('slides/read', { projectId: '講義', limit: 100 })).json;
    expect(read).toMatchObject({ projectId: '講義', revision: 1, schemas: { outline: SLIDES_OUTLINE_SCHEMA, maxRepairsPerPage: 2 }, script: { total: 150, nextOffset: 100 } });
    expect(read.layouts.map((layout: Json) => layout.id)).toEqual(['cover', 'chapter', 'points', 'image-text', 'compare', 'steps']);
    expect((await call('slides/read', { projectId: '講義', offset: 100 })).json.script.paragraphs[0].id).toBe('p101');
    expect(await call('slides/read', { projectId: 'nothing' })).toMatchObject({ status: 409, json: { error: { code: 'NOT_FOUND' } } });
  });
  it('不正な構成案は拒否し、文書を変えない（受け入れ 1）', async () => {
    const { cli, call, fresh, service, directory } = await connect(3);
    cli.requestProject('講義', 'slides');
    const t = await fresh(), before = service.inspect(directory, t.sessionId).document;
    const payload = { schema: 'harness-slides-outline/0', pages: [{ key: 's1', layout: 'cover', title: '題', sourceParagraphIds: ['p1', 'p2', 'p3'] }], glossary: [] };
    expect((await call('slides/validate', { ...t, kind: 'outline' }, payload)).json).toMatchObject({ ok: false, issues: [expect.objectContaining({ code: 'SCHEMA_VERSION', path: 'schema' })] });
    // 経路の印は、MCP を消す段まで 'mcp' のまま渡す（commands.ts）。
    expect((await call('slides/apply-outline', { ...t, operationId: 'o1' }, payload)).json).toMatchObject({ status: 'rejected', route: 'mcp' });
    expect(service.inspect(directory, t.sessionId).document).toEqual(before);
  });
  it('構成案 → 人の確定 → 本文 → 結果照会 → 取消。誤りは位置・理由・次にすることを返す', async () => {
    const { cli, call, fresh, service, directory } = await connect(6);
    cli.requestProject('講義', 'slides');
    const outline = { schema: SLIDES_OUTLINE_SCHEMA, glossary: [], pages: [{ key: 's1', layout: 'cover', title: '表紙', sourceParagraphIds: ['p1', 'p2', 'p3'] },
      { key: 's2', layout: 'points', title: '要点', sourceParagraphIds: ['p4', 'p5', 'p6'] }] };
    const applied = (await call('slides/apply-outline', { ...await fresh(), operationId: 'o1', model: 'codex' }, outline)).json;
    expect(applied).toMatchObject({ status: 'applied' });
    expect(await call('slides/apply-pages', { ...await fresh(), operationId: 'p0', runId: applied.runId }, [pageBody('s1', 'cover')]))
      .toMatchObject({ status: 409, json: { error: { code: 'RUN_STATE', recovery: expect.stringContaining('この構成で作る') } } });
    const t = await fresh();
    service.agentApply(directory, { sessionId: t.sessionId, expectedRevision: t.expectedRevision, executionId: 'confirm', command: { type: 'confirm-outline' } });
    expect((await call('slides/apply-pages', { ...await fresh(), operationId: 'p1', runId: applied.runId }, [pageBody('s1', 'cover')])).json)
      .toMatchObject({ status: 'applied', pages: [{ key: 's1', result: 'applied' }] });
    expect((await call('slides/runs', { projectId: '講義', operationId: 'p1' })).json).toMatchObject({ operation: { operationId: 'p1', status: 'applied' } });
    expect((await call('slides/runs', { projectId: '講義' })).json.generation.pages.map((page: Json) => page.status)).toEqual(['generated', 'pending']);
    expect((await call('slides/cancel', { ...await fresh(), operationId: 'c1', runId: applied.runId })).json).toMatchObject({ status: 'applied', tool: 'cancel' });
    const load = new SlidesStore(directory).load();
    expect(load.kind === 'ok' && load.saved.document.generation!.status).toBe('cancelled');
    expect(await call('slides/apply-pages', { ...t, operationId: 'p9', runId: applied.runId }, [pageBody('s2', 'points')]))
      .toMatchObject({ status: 409, json: { error: { code: 'REVISION_CONFLICT' } } });
  });
});

describe('対象確認（スライド）', () => {
  it('依頼の番号の案件と違えば、構成案を受け取らず文書を変えない', async () => {
    const { cli, call, fresh, service, directory } = await connect(3);
    cli.requestProject('別の案件', 'slides');
    const target = await fresh();
    const result = await call('slides/apply-outline', { ...target, operationId: 'op-guard-1' }, { schema: SLIDES_OUTLINE_SCHEMA, glossary: [], pages: [] });
    expect(result).toMatchObject({ status: 409, json: { error: { code: 'REQUEST_PROJECT_MISMATCH', recovery: expect.any(String) } } });
    expect(service.open(directory).document.revision).toBe(target.expectedRevision);
  });
  it('依頼した案件なら、今までどおり処理する（読む命令は確かめない）', async () => {
    const { cli, call, fresh } = await connect(3);
    expect((await call('slides/read', { projectId: '講義' })).status).toBe(200);
    cli.requestProject('講義', 'slides');
    const target = await fresh();
    const result = await call('slides/apply-outline', { ...target, operationId: 'op-guard-2' }, { schema: SLIDES_OUTLINE_SCHEMA, glossary: [], pages: [] });
    expect(result.json.error?.code ?? '').not.toMatch(/^REQUEST_/);
  });
});
