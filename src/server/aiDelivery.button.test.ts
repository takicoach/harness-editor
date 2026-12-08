import { describe, expect, it } from 'vitest';
import { AiAgentStateRegistry } from './aiAgentState';
import { createButtonDelivery, SUBMIT_DELAY_MS } from './aiDelivery';
import { AiRequestLedger } from './aiRequests';
import type { AiToolId } from './aiTools';
import { createInstructionInbox } from './instructionInbox';
import { handleTerminalInput, hasTerminalDraft } from './aiTerminalInput';
import { AiFocusRegistry } from './aiFocus';

/** 偽の端末・本物の受け箱・台帳・AI の状態で、画面のボタンの依頼の届け方を確かめる（実物の AI・通信は使わない）。 */
function setup(tool: AiToolId = 'claude', opts: { hooks?: boolean } = {}) {
  const inbox = createInstructionInbox(), ledger = new AiRequestLedger(() => 1000), agent = new AiAgentStateRegistry(() => 1000);
  const focus = new AiFocusRegistry(() => 1000, 15000);
  const writes: string[] = [];
  const timers: Array<() => void> = [];
  let state: 'idle' | 'running' | 'exited' = 'running';
  const sid = 'sid-1';
  const pty = {
    state: () => state, currentTool: () => tool, sessionId: () => (state === 'running' ? sid : null),
    paste: (text: string) => { if (state !== 'running') return { ok: false as const, error: '端末がありません' }; writes.push(`paste:${text}`); agent.noteInput(); return { ok: true as const }; },
    write: (data: string) => { writes.push(`write:${JSON.stringify(data)}`); },
  };
  const deps = { focus, inbox, input: agent, requests: ledger, hooks: () => agent.current()?.hooks === true };
  const terminal = (data: string) => handleTerminalInput(data, deps);
  const delivery = createButtonDelivery({ pty, agent, inbox, ledger, hasDraft: () => hasTerminalDraft(focus),
    terminalInput: data => handleTerminalInput(data, deps, { serverSubmit: true }),
    schedule: (fn, ms) => { expect(ms).toBe(SUBMIT_DELAY_MS); timers.push(fn); return () => undefined; } });
  ledger.startGeneration(sid);
  agent.started(sid, false, opts.hooks ?? tool === 'claude');
  if (tool === 'claude' && (opts.hooks ?? true)) agent.receive(sid, 'SessionStart', { source: 'startup' });
  let n = 0;
  const ask = (projectId = 'a', text = '冒頭を詰めて') => {
    const { record } = inbox.enqueuePasted({ projectId, projectDir: `/abs/${projectId}`, text, context: { frame: 0, timeSec: 0, selection: null } }, { waiting: true });
    n += 1;
    delivery.enqueue({ recordId: record.id, text: `【案件「${projectId}」（ID: ${projectId}）】${text}（依頼 #${record.id.replace('inst-', '')}）`, target: { projectId, projectName: projectId, mode: 'video' } });
    return record.id;
  };
  const flush = () => { while (timers.length) timers.shift()!(); };
  const record = (id: string) => [...inbox.list('a'), ...inbox.list('b')].find(item => item.id === id)!;
  return { inbox, ledger, agent, focus, writes, delivery, ask, flush, record, terminal, sid, exit: () => { state = 'exited'; inbox.failPasted(); agent.exited(); }, count: () => n };
}

describe('画面のボタンの依頼の届け方（受け箱から、届けてよい時だけ貼って送信まで）', () => {
  it('Claude が入力待ちで入力欄が空なら、番号と案件の付いた文を貼り、間を空けて Enter まで送る。依頼は作業中になり、台帳に同じ番号で作る', () => {
    const t = setup('claude');
    const id = t.ask();
    expect(t.writes).toEqual([`paste:【案件「a」（ID: a）】冒頭を詰めて（依頼 #${id.replace('inst-', '')}）`]);
    expect(t.record(id).delivery).toEqual({ state: 'delivered', reason: null, submitted: false });
    expect(t.delivery.busy()).toBe(true);
    t.flush();
    expect(t.writes.at(-1)).toBe('write:"\\r"');
    expect(t.record(id)).toMatchObject({ status: 'processing', delivery: { state: 'delivered', submitted: true } });
    expect(t.ledger.get(id)).toMatchObject({ projectId: 'a', source: 'button', state: 'open' });
    expect(t.delivery.busy()).toBe(false);
  });
  it('Claude が作業中（確認の画面なし）でも届ける（順番待ちに入る）', () => {
    const t = setup('claude');
    t.agent.receive(t.sid, 'UserPromptSubmit', {});
    const id = t.ask();
    t.flush();
    expect(t.writes).toHaveLength(2);
    expect(t.record(id).status).toBe('processing');
  });
  it('確認・選択の画面が出ている間は届けず、理由を付けて待たせる。閉じた後（知らせ）に届く', () => {
    const t = setup('claude');
    t.agent.receive(t.sid, 'PermissionRequest', {});
    const id = t.ask();
    expect(t.writes).toEqual([]);
    expect(t.record(id).delivery).toEqual({ state: 'waiting', reason: 'permission', submitted: false });
    expect(t.ledger.get(id)).toBeNull();
    t.terminal('\r'); // 利用者が画面で答えた
    t.agent.receive(t.sid, 'Stop', {});
    t.delivery.pump();
    t.flush();
    expect(t.writes).toHaveLength(2);
    expect(t.record(id).status).toBe('processing');
  });
  it('貼ってから Enter までの間に確認の画面が出たら Enter を送らず、利用者の Enter を待つ表示にする', () => {
    const t = setup('claude');
    const id = t.ask();
    t.agent.receive(t.sid, 'PermissionRequest', {});
    t.flush();
    expect(t.writes.some(write => write.startsWith('write:'))).toBe(false);
    expect(t.record(id)).toMatchObject({ status: 'pending', delivery: { state: 'delivered', submitted: false } });
  });
  it('貼ってから Enter までの間に利用者が何か打ったら Enter を送らない', () => {
    const t = setup('claude');
    const id = t.ask();
    t.terminal('x');
    t.flush();
    expect(t.writes.some(write => write.startsWith('write:'))).toBe(false);
    expect(t.record(id).delivery?.submitted).toBe(false);
  });
  it('状態が分からない Claude（フックの知らせがまだ無い）には届けない', () => {
    const t = setup('claude', { hooks: false });
    const id = t.ask();
    expect(t.writes).toEqual([]);
    expect(t.record(id).delivery?.reason).toBe('unknown');
  });
  it('書きかけ（端末に打った文）がある間は待たせる', () => {
    const t = setup('claude');
    t.terminal('途中まで');
    const id = t.ask();
    expect(t.writes).toEqual([]);
    expect(t.record(id).delivery?.reason).toBe('draft');
  });
  it('同じ依頼は 2 回届けない。待っている依頼は古い順に 1 件ずつ届ける', () => {
    const t = setup('claude');
    t.agent.receive(t.sid, 'PermissionRequest', {});
    const first = t.ask('a', '一つ目'), second = t.ask('b', '二つ目');
    expect(t.record(second).delivery?.reason).toBe('permission');
    t.terminal('\r');
    t.agent.receive(t.sid, 'Stop', {});
    t.delivery.pump();
    t.delivery.pump();
    expect(t.writes.filter(write => write.startsWith('paste:'))).toHaveLength(1);
    expect(t.writes[0]).toContain('一つ目');
    t.flush();
    // 一つ目の送信の知らせ（UserPromptSubmit）で入力欄が空に戻ると、作業中でも二つ目が届く。
    t.agent.receive(t.sid, 'UserPromptSubmit', {});
    t.delivery.pump();
    t.flush();
    const pastes = t.writes.filter(write => write.startsWith('paste:'));
    expect(pastes).toHaveLength(2);
    expect(pastes[1]).toContain('二つ目');
    expect(t.record(first).status).toBe('processing');
    expect(t.record(second).status).toBe('processing');
    t.delivery.pump();
    expect(t.writes.filter(write => write.startsWith('paste:'))).toHaveLength(2);
  });
  it('Codex: 開いている依頼が無ければ届ける。前の依頼が開いている間は待ち、report（台帳で閉じる）の後に届く', () => {
    const t = setup('codex');
    const first = t.ask('a', '一つ目');
    t.flush();
    expect(t.record(first).status).toBe('processing');
    const second = t.ask('b', '二つ目');
    expect(t.record(second).delivery).toEqual({ state: 'waiting', reason: 'previous', submitted: false });
    expect(t.writes.filter(write => write.startsWith('paste:'))).toHaveLength(1);
    t.inbox.updateStatus(first, 'done', '終わり');
    t.ledger.close(first, 'done');
    t.delivery.pump();
    t.flush();
    expect(t.record(second).status).toBe('processing');
    expect(t.writes.filter(write => write.startsWith('paste:'))).toHaveLength(2);
  });
  it('Codex の「今すぐ届ける」は、開いている依頼があっても届ける。書きかけは守る', () => {
    const t = setup('codex');
    t.ask('a', '一つ目');
    t.flush();
    const second = t.ask('b', '二つ目');
    t.terminal('打ちかけ');
    expect(t.delivery.deliverNow(second)).toMatchObject({ ok: false, code: 'DELIVERY_WAIT' });
    expect(t.writes.filter(write => write.startsWith('paste:'))).toHaveLength(1);
    t.terminal('\r'); // 利用者が自分の文を送った（Codex では端末の依頼になる）
    expect(t.delivery.deliverNow(second)).toEqual({ ok: true });
    t.flush();
    expect(t.record(second).status).toBe('processing');
    expect(t.delivery.deliverNow(second)).toMatchObject({ ok: false, code: 'NOT_WAITING' });
  });
  it('Claude の確認の画面は「今すぐ届ける」でも届けない', () => {
    const t = setup('claude');
    t.agent.receive(t.sid, 'PermissionRequest', {});
    const id = t.ask();
    expect(t.delivery.deliverNow(id)).toMatchObject({ ok: false, code: 'DELIVERY_WAIT' });
    expect(t.writes).toEqual([]);
  });
  it('AI が終了したら待っている依頼は失敗になり、その後に届けない', () => {
    const t = setup('claude');
    t.agent.receive(t.sid, 'PermissionRequest', {});
    const id = t.ask();
    t.exit();
    t.delivery.pump();
    expect(t.writes).toEqual([]);
    expect(t.record(id).status).toBe('failed');
  });
  it('端末が動いていない間は届けない（AI が起動していない時は、受付の口が断る）', () => {
    const t = setup('claude');
    t.exit();
    const { record } = t.inbox.enqueuePasted({ projectId: 'a', projectDir: '/abs/a', text: 'x', context: { frame: 0, timeSec: 0, selection: null } }, { waiting: true });
    t.delivery.enqueue({ recordId: record.id, text: 'x', target: { projectId: 'a', projectName: 'a', mode: 'video' } });
    expect(t.writes).toEqual([]);
    expect(t.ledger.get(record.id)).toBeNull();
  });
});
