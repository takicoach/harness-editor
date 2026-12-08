import { win32 } from 'node:path';
import { expect, it, vi } from 'vitest';

const part = vi.hoisted(() => ({
  createEditNoteRequests: vi.fn(),
  editNoteRequestBodySchema: { safeParse: vi.fn() },
  editNoteCancelBodySchema: { safeParse: vi.fn() },
  videoGuide: '編集指示の案内',
  notesReadCommand: { name: 'notes read', summary: '編集指示の依頼を読む', access: 'read', schema: { safeParse: vi.fn() }, run: vi.fn() },
}));

const isNotesPart = (file: string | undefined) => file !== undefined && win32.basename(file) === 'editNotesServerPart.ts';
vi.mock('node:fs', async load => {
  const actual = await load<typeof import('node:fs')>();
  return { ...actual, statSync: new Proxy(actual.statSync, {
    apply(target, receiver, args) {
      return typeof args[0] === 'string' && isNotesPart(args[0])
        ? { isFile: () => true }
        : Reflect.apply(target, receiver, args);
    },
  }) };
});
vi.mock('./optionalPart', async load => {
  const actual = await load<typeof import('./optionalPart')>();
  return { ...actual, importServerModule: async (file: string) => isNotesPart(file) ? part : actual.importServerModule(file) };
});

it.each([
  ['options がない', undefined],
  ['projectId がない', { requestId: { type: 'string', help: '依頼番号' } }],
  ['依頼番号の型が違う', { requestId: { type: 'number', help: '依頼番号' }, projectId: { type: 'string', help: '案件' } }],
  ['引数の説明がない', { requestId: { type: 'string' }, projectId: { type: 'string', help: '案件' } }],
  ['壊れた追加項目がある', { requestId: { type: 'string', help: '依頼番号' }, projectId: { type: 'string', help: '案件' }, extra: null }],
] as const)('同梱部品に %s 場合も共通の CLI 一覧は使え、編集指示だけを断る', async (_label, options) => {
  vi.resetModules();
  Object.assign(part.notesReadCommand, { options });
  const { startCliTestServer } = await import('./cli/testServer');
  const cli = await startCliTestServer();
  try {
    const list = await cli.call('agent-context');
    expect(list.status).toBe(200);
    expect(list.json.commands.map((command: { name: string }) => command.name)).toContain('video apply');
    expect(list.json.commands.map((command: { name: string }) => command.name)).not.toContain('notes read');
    expect(await cli.call('notes/read')).toMatchObject({ status: 503, json: { error: { code: 'EDIT_NOTES_UNAVAILABLE' } } });
    expect(part.notesReadCommand.run).not.toHaveBeenCalled();
  } finally { await cli.close(); }
});
