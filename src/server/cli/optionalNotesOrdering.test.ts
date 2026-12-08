import { expect, it, vi } from 'vitest';
import { CLI_COMMANDS, type CliContext } from './commands';
import { cliTestRequest, startCliTestServer } from './testServer';
import { editNotesAvailable } from '../optionalEditNotes';

it.skipIf(!editNotesAvailable())('指示を含む CLI 編集は依頼を照合した時点から実行まで制御を渡さない', async () => {
  const cli = await startCliTestServer();
  try {
    const request = cli.requestProject('a');
    const order: string[] = [];
    const check = cli.requests.checkWrite.bind(cli.requests);
    vi.spyOn(cli.requests, 'checkWrite').mockImplementation((...args) => {
      const result = check(...args);
      order.push('authorized');
      queueMicrotask(() => { order.push('close'); cli.requests.close(request, 'cancelled'); });
      return result;
    });
    vi.spyOn(cli.service!, 'applyTarget').mockImplementation(() => { order.push('apply'); return {} as never; });
    const input = { ...cliTestRequest('a'), changes: [],
      sequence: { documentId: 'd1', commands: [{ type: 'set-edit-note-status', noteId: 'n1', requestId: 'enr-1', version: 1, status: 'ai-done', summary: '済' }] } };
    expect((await cli.call('video/apply', { args: { project: 'a', request }, input })).status).toBe(200);
    expect(order).toEqual(['authorized', 'apply', 'close']);
  } finally { await cli.close(); }
});

it('番号なし context は部品を待たず、呼ばれた時点の画面と依頼を読む', async () => {
  const cli = await startCliTestServer();
  try {
    const contextCommand = CLI_COMMANDS.find(command => command.name === 'context')!;
    cli.requestProject('a');
    const primary = vi.spyOn(cli.focus, 'primary');
    const answer = contextCommand.run({}, { focus: cli.focus, requests: cli.requests, documents: async () => [] } as unknown as CliContext);
    expect(primary).toHaveBeenCalled();
    await answer;
  } finally { await cli.close(); }
});
