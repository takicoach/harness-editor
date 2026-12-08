// mcp/tools.test.ts のうち report の検査を写した（待機 getNextInstruction は harness-editor コマンドに無いので写さない）。
import { describe, expect, it } from 'vitest';
import { createInstructionInbox } from './instructionInbox';
import { reportInstructionStatus } from './instructionReport';
import { AiRequestLedger } from './aiRequests';
import type { InstructionContext } from '../shared/types';

const CTX: InstructionContext = { frame: 0, timeSec: 0, selection: null };
function enq(inbox: ReturnType<typeof createInstructionInbox>, text: string) {
  return inbox.enqueuePasted({ projectId: 'p', projectDir: '/abs/p', text, context: CTX }).record;
}

describe('reportInstructionStatus', () => {
  it('done に更新し ok を返す', () => {
    const inbox = createInstructionInbox();
    const rec = enq(inbox, 'x');
    inbox.markPastedSubmitted();
    const out = reportInstructionStatus(inbox, { id: rec.id, status: 'done', reply: '完了' });
    expect(out.ok).toBe(true);
    const [first] = inbox.list('p');
    expect(first?.status).toBe('done');
  });

  it('未知 id は ok=false', () => {
    const inbox = createInstructionInbox();
    const out = reportInstructionStatus(inbox, { id: 'none', status: 'done', reply: '' });
    expect(out.ok).toBe(false);
  });
});

describe('report の依頼番号', () => {
  it('「#番号」で返された報告も受け付ける', () => {
    const inbox = createInstructionInbox();
    const { record } = inbox.enqueuePasted({ projectId: 'p', projectDir: '/root/p', text: 'スライド: 構成案を作って', context: { frame: 0, timeSec: 0, selection: null } });
    inbox.markPastedSubmitted();
    expect(reportInstructionStatus(inbox, { id: `#${record.id.replace('inst-', '')}`, status: 'done', reply: '済み' })).toEqual({ ok: true });
  });
});

describe('report で依頼を閉じる（依頼の台帳）', () => {
  const ledger = () => { const requests = new AiRequestLedger(() => 1); requests.startGeneration('g'); return requests; };
  it('端末からの依頼（r-…）は受け箱に無くても台帳で閉じ、ok を返す。閉じた依頼には書けない', () => {
    const inbox = createInstructionInbox(), requests = ledger();
    const request = requests.create({ projectId: 'p', projectName: 'p', mode: 'video', source: 'terminal' });
    expect(reportInstructionStatus(inbox, { id: request.id, status: 'done', reply: '済み' }, requests)).toEqual({ ok: true });
    expect(requests.get(request.id)?.state).toBe('done');
    expect(requests.checkWrite(request.id, 'p')).toMatchObject({ code: 'REQUEST_CLOSED' });
    // 2 回目の報告は閉じ直さない。
    expect(reportInstructionStatus(inbox, { id: request.id, status: 'failed', reply: '' }, requests)).toEqual({ ok: false });
  });
  it('失敗の報告でも依頼は閉じる（終わった依頼として扱う）。ボタンの依頼は受け箱と台帳の両方が終わる', () => {
    const inbox = createInstructionInbox(), requests = ledger();
    requests.followInbox(inbox);
    const record = enq(inbox, 'x');
    requests.create({ projectId: 'p', projectName: 'p', mode: 'video', id: record.id, source: 'button' });
    inbox.markPastedSubmitted();
    expect(reportInstructionStatus(inbox, { id: `#${record.id.replace('inst-', '')}`, status: 'failed', reply: 'できませんでした' }, requests)).toEqual({ ok: true });
    expect(inbox.list('p')[0]?.status).toBe('failed');
    expect(requests.get(record.id)?.state).not.toBe('open');
  });
});
