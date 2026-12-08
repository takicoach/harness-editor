// mcp/slidesRegistration.test.ts・thumbnailRegistration.test.ts の検査を、/api/cli の guide と agent-context で見る。
// MCP の「道具が登録されている」検査は、agent-context の命令一覧にスライド 6 個・サムネ 9 個がある検査に置き換えた。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SLIDES_REQUEST_WORKFLOW, THUMBNAIL_REQUEST_WORKFLOW } from '../../shared/agentPrompts';
import { startCliTestServer, type CliTestServer } from './testServer';

let cli: CliTestServer;
// 編集画面が無くても（heartbeat なし・サービスなし）スライドとサムネの案内は出る。
beforeEach(async () => { cli = await startCliTestServer({ snapshot: null }); cli.service = undefined; });
afterEach(async () => { await cli.close(); });

const commandNames = async () => (await cli.call('agent-context')).json.commands.map((command: { name: string }) => command.name) as string[];
/** MCP の道具名（slides_read・editor_context など）が残っていないか。 */
const MCP_NAME = /\b(?:slides|thumbnail|editor)_[a-z_]+|report_instruction_status/;

describe('スライドの案内', () => {
  it('編集画面が無くても、命令一覧にスライドの命令 6 つと context・report が出る', async () => {
    expect(await commandNames()).toEqual(expect.arrayContaining(['context', 'report',
      'slides read', 'slides validate', 'slides apply-outline', 'slides apply-pages', 'slides runs', 'slides cancel']));
    expect((await commandNames()).filter(name => name.startsWith('slides '))).toHaveLength(6);
  });
  it('guide slides はスライドの手順を、命令の名前で返す', async () => {
    const result = await cli.call('guide/slides');
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ mode: 'slides', guide: expect.stringContaining(SLIDES_REQUEST_WORKFLOW) });
    expect(result.json.guide).toContain('harness-editor slides apply-outline');
    expect(result.json.guide).not.toMatch(MCP_NAME);
  });
});

describe('サムネの案内', () => {
  it('編集画面が無くても、命令一覧にサムネの命令 9 つが出る', async () => {
    expect(await commandNames()).toEqual(expect.arrayContaining(['thumbnail begin', 'thumbnail read', 'thumbnail research', 'thumbnail research-save',
      'thumbnail frames', 'thumbnail cutout', 'thumbnail preview', 'thumbnail apply', 'thumbnail runs']));
    expect((await commandNames()).filter(name => name.startsWith('thumbnail '))).toHaveLength(9);
  });
  it('guide thumbnail はサムネの手順を、命令の名前で返す', async () => {
    const result = await cli.call('guide/thumbnail');
    expect(result.json).toMatchObject({ mode: 'thumbnail', guide: expect.stringContaining(THUMBNAIL_REQUEST_WORKFLOW) });
    expect(result.json.guide).toContain('harness-editor thumbnail begin');
    expect(result.json.guide).not.toMatch(MCP_NAME);
  });
});
