import { describe, expect, it } from 'vitest';
import { createInstructionInbox } from './instructionInbox';

const input = (text: string, projectId = 'projA') => ({ projectId, projectDir: `/abs/${projectId}`, text, context: { frame: 0, timeSec: 0, selection: null } });

describe('受け箱: 届ける前に待たせる依頼（設計 3.3）', () => {
  it('待たせて作った依頼は「待っている」の印を持ち、古い順に並ぶ', () => {
    const inbox = createInstructionInbox();
    const a = inbox.enqueuePasted(input('A'), { waiting: true }).record;
    const b = inbox.enqueuePasted(input('B', 'projB'), { waiting: true }).record;
    expect(a).toMatchObject({ status: 'pending', delivery: { state: 'waiting', reason: null, submitted: false } });
    expect(inbox.waitingPasted().map(record => record.id)).toEqual([a.id, b.id]);
  });
  it('待っている依頼は入力欄に無いので、送信待ちの貼り付けに数えず、Enter で作業中にも、別の案件の送信で取り下げにもしない', () => {
    const inbox = createInstructionInbox();
    const waiting = inbox.enqueuePasted(input('待つ'), { waiting: true }).record;
    const pasted = inbox.enqueuePasted(input('貼った')).record;
    expect(inbox.pendingPasted().map(record => record.id)).toEqual([pasted.id]);
    expect(inbox.pendingPastedProjectIds()).toEqual(['projA']);
    expect(inbox.markPastedSubmitted().map(record => record.id)).toEqual([pasted.id]);
    expect(inbox.supersedePasted()).toEqual([]);
    expect(inbox.list('projA').find(record => record.id === waiting.id)?.status).toBe('pending');
  });
  it('入れた（delivered）後は、送信待ちの貼り付けとして数え、Enter で作業中になる', () => {
    const inbox = createInstructionInbox();
    const record = inbox.enqueuePasted(input('A'), { waiting: true }).record;
    inbox.setDelivery(record.id, { state: 'delivered', reason: null, submitted: false });
    expect(inbox.waitingPasted()).toEqual([]);
    expect(inbox.pendingPasted().map(item => item.id)).toEqual([record.id]);
    expect(inbox.markPastedSubmitted()[0]).toMatchObject({ id: record.id, status: 'processing' });
  });
  it('状態の変化は知らせる（画面の表示が変わる）。同じ状態は知らせない。送信待ちの依頼の時だけ変えられる', () => {
    const inbox = createInstructionInbox();
    const seen: string[] = [];
    inbox.subscribe(record => { seen.push(`${record.id}:${record.delivery?.state}:${record.delivery?.reason}`); });
    const record = inbox.enqueuePasted(input('A'), { waiting: true }).record;
    expect(inbox.setDelivery(record.id, { state: 'waiting', reason: 'permission', submitted: false })?.delivery?.reason).toBe('permission');
    inbox.setDelivery(record.id, { state: 'waiting', reason: 'permission', submitted: false });
    expect(seen).toEqual([`${record.id}:waiting:null`, `${record.id}:waiting:permission`]);
    inbox.updateStatus(record.id, 'failed', '取り消し');
    expect(inbox.setDelivery(record.id, { state: 'delivered', reason: null, submitted: true })).toBeNull();
    expect(inbox.setDelivery('inst-999', { state: 'delivered', reason: null, submitted: true })).toBeNull();
  });
  it('AI が終了したら、待っている依頼も「送られませんでした」にする', () => {
    const inbox = createInstructionInbox();
    const record = inbox.enqueuePasted(input('A'), { waiting: true }).record;
    expect(inbox.failPasted().map(item => item.id)).toEqual([record.id]);
    expect(inbox.waitingPasted()).toEqual([]);
  });
});
