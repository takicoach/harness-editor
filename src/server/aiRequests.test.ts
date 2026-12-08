import { describe, expect, it, vi } from 'vitest';
import { createInstructionInbox } from './instructionInbox';
import { AI_REQUEST_IDLE_MS, AiRequestLedger, isAiRequestDenial, requestTargetOf, type AiRequestDenial } from './aiRequests';

const make = () => {
  let now = 1_000;
  const ledger = new AiRequestLedger(() => now);
  ledger.startGeneration('gen-1');
  return { ledger, tick: (ms: number) => { now += ms; } };
};
const A = { projectId: 'a', projectName: '講義 A', mode: 'video' as const };
const B = { projectId: 'b', projectName: '講義 B', mode: 'video' as const };
const denial = (value: unknown): AiRequestDenial => { if (!isAiRequestDenial(value)) throw new Error(`断られていない: ${JSON.stringify(value)}`); return value; };

describe('依頼の台帳（AiRequestLedger）', () => {
  it('端末からの依頼は r- と 16 進 8 桁の番号、ボタンの依頼は渡した番号をそのまま使う。今の起動の世代を持つ', () => {
    const { ledger } = make();
    const terminal = ledger.create({ ...A, source: 'terminal' });
    expect(terminal).toMatchObject({ ...A, source: 'terminal', generation: 'gen-1', state: 'open', createdAt: 1_000, lastWriteAt: null, handed: false });
    expect(terminal.id).toMatch(/^r-[0-9a-f]{8}$/);
    const button = ledger.create({ ...B, id: 'inst-7', source: 'button' });
    expect(button).toMatchObject({ id: 'inst-7', source: 'button', handed: true });
    expect(ledger.get('inst-7')).toEqual(button);
    // 一覧は新しい順。
    expect(ledger.list().map(item => item.id)).toEqual(['inst-7', terminal.id]);
  });
  it('ボタンの依頼の番号は「#7」「7」でも引ける（依頼文の「（依頼 #7）」の書き方）', () => {
    const { ledger } = make();
    ledger.create({ ...A, id: 'inst-7', source: 'button' });
    expect(ledger.get('#7')?.id).toBe('inst-7');
    expect(ledger.get('7')?.id).toBe('inst-7');
    expect(ledger.checkWrite('#7', 'a')).toMatchObject({ id: 'inst-7' });
  });
  it('同じ番号で別の案件の依頼は作らない（取り違えの元になる）', () => {
    const { ledger } = make();
    ledger.create({ ...A, id: 'inst-1', source: 'button' });
    expect(ledger.create({ ...A, id: 'inst-1', source: 'button' }).projectId).toBe('a');
    expect(() => ledger.create({ ...B, id: 'inst-1', source: 'button' })).toThrow();
  });
  it('端末を起動し直すと、前の世代の依頼は閉じて書けなくなる', () => {
    const { ledger } = make();
    const request = ledger.create({ ...A, source: 'terminal' });
    ledger.startGeneration('gen-2');
    expect(ledger.get(request.id)?.state).toBe('cancelled');
    expect(denial(ledger.checkWrite(request.id, 'a')).code).toBe('REQUEST_CLOSED');
    // 新しい世代の依頼は書ける。
    expect(ledger.checkWrite(ledger.create({ ...A, source: 'terminal' }).id, 'a')).toMatchObject({ generation: 'gen-2' });
  });
  it('フックの無い AI 用: まだ渡していない一番古い端末からの依頼を 1 件ずつ渡す。残りの数も返す', () => {
    const { ledger, tick } = make();
    ledger.create({ ...A, id: 'inst-1', source: 'button' });
    const first = ledger.create({ ...A, source: 'terminal' }); tick(1);
    const second = ledger.create({ ...B, source: 'terminal' }); tick(1);
    ledger.create({ ...B, source: 'terminal', handed: true });
    expect(ledger.handNextTerminal()).toEqual({ request: expect.objectContaining({ id: first.id, handed: true }), pending: 2 });
    expect(ledger.handNextTerminal()).toEqual({ request: expect.objectContaining({ id: second.id }), pending: 1 });
    expect(ledger.handNextTerminal()).toBeNull();
  });
  it('閉じた依頼と前の世代の依頼は渡さない', () => {
    const { ledger } = make();
    const old = ledger.create({ ...A, source: 'terminal' });
    ledger.startGeneration('gen-2');
    expect(ledger.handNextTerminal()).toBeNull();
    const closed = ledger.create({ ...A, source: 'terminal' });
    ledger.close(closed.id, 'done');
    expect(ledger.handNextTerminal()).toBeNull();
    expect(ledger.get(old.id)?.state).toBe('cancelled');
  });
  it('閉じた依頼には書けない（終わった・取り消した）。閉じ直しで状態は変わらない', () => {
    const { ledger } = make();
    const done = ledger.create({ ...A, source: 'terminal' }), cancelled = ledger.create({ ...A, source: 'terminal' });
    ledger.close(done.id, 'done'); ledger.close(cancelled.id, 'cancelled');
    ledger.close(done.id, 'cancelled');
    expect(ledger.get(done.id)?.state).toBe('done');
    for (const id of [done.id, cancelled.id]) expect(denial(ledger.checkWrite(id, 'a')).code).toBe('REQUEST_CLOSED');
  });
  it('最後の書き込み（無ければ作成）から 6 時間たった依頼は閉じる。書き込みのたびに数え直す', () => {
    const { ledger, tick } = make();
    const request = ledger.create({ ...A, source: 'terminal' });
    tick(AI_REQUEST_IDLE_MS - 1);
    expect(ledger.checkWrite(request.id, 'a')).toMatchObject({ id: request.id, lastWriteAt: 1_000 + AI_REQUEST_IDLE_MS - 1 });
    tick(AI_REQUEST_IDLE_MS - 1);
    expect(ledger.checkWrite(request.id, 'a')).toMatchObject({ id: request.id });
    tick(AI_REQUEST_IDLE_MS);
    expect(denial(ledger.checkWrite(request.id, 'a')).code).toBe('REQUEST_CLOSED');
    expect(ledger.get(request.id)?.state).toBe('done');
    const idle = ledger.create({ ...A, source: 'terminal' });
    tick(AI_REQUEST_IDLE_MS);
    expect(ledger.list().find(item => item.id === idle.id)?.state).toBe('done');
  });
  it('照合の 5 つの断り方: 番号なし・知らない番号・閉じた依頼・案件の不一致・モードの不一致。断った時は書き込みの時刻を進めない', () => {
    const { ledger } = make();
    const request = ledger.create({ ...A, source: 'terminal' });
    expect(denial(ledger.checkWrite(undefined, 'a')).code).toBe('REQUEST_REQUIRED');
    expect(denial(ledger.checkWrite('', 'a')).code).toBe('REQUEST_REQUIRED');
    expect(denial(ledger.checkWrite('r-00000000', 'a')).code).toBe('REQUEST_UNKNOWN');
    const mismatch = denial(ledger.checkWrite(request.id, 'b'));
    expect(mismatch.code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(mismatch.message).toContain('講義 A');
    expect(denial(ledger.checkWrite(request.id, 'a', 'thumbnail')).code).toBe('REQUEST_MODE_MISMATCH');
    expect(ledger.get(request.id)?.lastWriteAt).toBeNull();
    ledger.close(request.id, 'done');
    expect(denial(ledger.checkWrite(request.id, 'a')).code).toBe('REQUEST_CLOSED');
    for (const code of ['REQUEST_REQUIRED', 'REQUEST_UNKNOWN'] as const) {
      const item = denial(code === 'REQUEST_REQUIRED' ? ledger.checkWrite(undefined, 'a') : ledger.checkWrite('r-ffffffff', 'a'));
      expect(item.recovery).toContain('harness-editor context');
    }
  });
  it('A・B の両方に依頼がある時、A の番号で B へは書けない（逆も同じ）', () => {
    const { ledger } = make();
    const a = ledger.create({ ...A, source: 'terminal' }), b = ledger.create({ ...B, source: 'terminal' });
    expect(denial(ledger.checkWrite(a.id, 'b')).code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(denial(ledger.checkWrite(b.id, 'a')).code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(ledger.checkWrite(a.id, 'a')).toMatchObject({ id: a.id });
    expect(ledger.checkWrite(b.id, 'b')).toMatchObject({ id: b.id });
  });
  it('案件を名指ししない書き込み（projectId が分からない）でも、番号の照合は行う', () => {
    const { ledger } = make();
    const request = ledger.create({ ...A, source: 'terminal' });
    expect(denial(ledger.checkWrite(undefined, undefined)).code).toBe('REQUEST_REQUIRED');
    expect(ledger.checkWrite(request.id, undefined)).toMatchObject({ id: request.id });
  });
  it('端末がまだ起動していない間の依頼は作れない（世代の無い依頼は誰も書けない）', () => {
    const ledger = new AiRequestLedger(() => 1);
    expect(() => ledger.create({ ...A, source: 'terminal' })).toThrow();
  });
  it('受け箱の依頼が終わった（報告・取り消し・失敗）ら、同じ番号の依頼を閉じる', () => {
    const { ledger } = make();
    const inbox = createInstructionInbox();
    ledger.followInbox(inbox);
    const { record } = inbox.enqueuePasted({ projectId: 'a', projectDir: '/a', text: '直して', context: { frame: 0, timeSec: 0, selection: null } });
    ledger.create({ ...A, id: record.id, source: 'button' });
    inbox.markPastedSubmitted();
    expect(ledger.get(record.id)?.state).toBe('open');
    inbox.updateStatus(record.id, 'done', '直しました');
    expect(ledger.get(record.id)?.state).toBe('done');
    const second = inbox.enqueuePasted({ projectId: 'a', projectDir: '/a', text: '直して 2', context: { frame: 0, timeSec: 0, selection: null } }).record;
    ledger.create({ ...A, id: second.id, source: 'button' });
    inbox.supersedePasted();
    expect(ledger.get(second.id)?.state).toBe('cancelled');
  });
});

describe('ボタンの依頼の案件（requestTargetOf）', () => {
  const screen = (projectId: string, mode: 'video' | 'slides' | 'thumbnail') => ({ projectId, projectName: `名前-${projectId}`, mode, target: null, playheadSec: null, selection: [], materials: '' });
  it('今の主画面が同じ案件なら、その名前とモード。違えば ID を名前にして、決めたモードを使う', () => {
    expect(requestTargetOf(screen('a', 'slides'), 'a', 'video')).toEqual({ projectId: 'a', projectName: '名前-a', mode: 'slides' });
    expect(requestTargetOf(screen('b', 'slides'), 'a', 'video')).toEqual({ projectId: 'a', projectName: 'a', mode: 'video' });
    expect(requestTargetOf(null, 'a', 'thumbnail')).toEqual({ projectId: 'a', projectName: 'a', mode: 'thumbnail' });
  });
  it('モードを固定する依頼（サムネ）は、画面のモードに関わらずそのモードにする', () => {
    expect(requestTargetOf(screen('a', 'video'), 'a', 'thumbnail', true)).toEqual({ projectId: 'a', projectName: '名前-a', mode: 'thumbnail' });
  });
});

describe('文字の無い Enter の控え（履歴から呼び出して送った依頼。M1 の Codex P2 の 2）', () => {
  const at = (projectId: string) => ({ projectId, projectName: `名前-${projectId}`, mode: 'video' as const, target: null, playheadSec: null, selection: [], materials: '' });
  it('開いている依頼が無い時の控えは、context が 1 回だけ、渡し済みの端末の依頼にして返す', () => {
    const { ledger } = make();
    ledger.noteBareSubmit(at('a'));
    expect(ledger.list()).toEqual([]);
    expect(ledger.handBareSubmit()).toMatchObject({ projectId: 'a', projectName: '名前-a', mode: 'video', source: 'terminal', handed: true, state: 'open' });
    expect(ledger.handBareSubmit()).toBeNull();
  });
  it('開いている依頼（どの入口でも）がある間の文字の無い Enter は控えない（許可や選択への答え）', () => {
    const { ledger } = make();
    ledger.create({ ...B, id: 'inst-1', source: 'button' });
    ledger.noteBareSubmit(at('a'));
    ledger.close('inst-1', 'done');
    expect(ledger.handBareSubmit()).toBeNull();
  });
  it('控えた後に開いている端末の依頼ができていたら、控えから作らずに捨てる', () => {
    const { ledger } = make();
    ledger.noteBareSubmit(at('a'));
    ledger.create({ ...B, source: 'terminal', handed: true });
    expect(ledger.handBareSubmit()).toBeNull();
    expect(ledger.list()).toHaveLength(1);
  });
  it('捨てる・ホームでの Enter・端末の起動し直しで控えは消える', () => {
    const { ledger } = make();
    ledger.noteBareSubmit(at('a')); ledger.discardBareSubmit();
    expect(ledger.handBareSubmit()).toBeNull();
    ledger.noteBareSubmit(at('a')); ledger.noteBareSubmit(null);
    expect(ledger.handBareSubmit()).toBeNull();
    ledger.noteBareSubmit(at('a')); ledger.startGeneration('gen-2');
    expect(ledger.handBareSubmit()).toBeNull();
  });
});

describe('台帳: 届け方のための数と知らせ（設計 3.3）', () => {
  it('今の端末の世代で開いている依頼を数える（閉じた・前の世代・6 時間たった依頼は数えない）', () => {
    let now = 1000;
    const ledger = new AiRequestLedger(() => now);
    ledger.startGeneration('g1');
    ledger.create({ id: 'inst-1', projectId: 'a', projectName: 'A', mode: 'video', source: 'button' });
    expect(ledger.openCount()).toBe(1);
    ledger.startGeneration('g2');
    expect(ledger.openCount()).toBe(0);
    ledger.create({ id: 'inst-2', projectId: 'a', projectName: 'A', mode: 'video', source: 'button' });
    ledger.create({ id: 'inst-3', projectId: 'b', projectName: 'B', mode: 'video', source: 'button' });
    ledger.close('inst-2', 'done');
    expect(ledger.openCount()).toBe(1);
    now += AI_REQUEST_IDLE_MS;
    expect(ledger.openCount()).toBe(0);
  });
  it('依頼が閉じた時（報告・取り消し・端末の起動し直し）に知らせる。閉じていた依頼の閉じ直しでは知らせない', () => {
    const ledger = new AiRequestLedger(() => 1000);
    const seen = vi.fn();
    const stop = ledger.onClose(seen);
    ledger.startGeneration('g1');
    ledger.create({ id: 'inst-1', projectId: 'a', projectName: 'A', mode: 'video', source: 'button' });
    ledger.create({ id: 'inst-2', projectId: 'a', projectName: 'A', mode: 'video', source: 'button' });
    ledger.close('inst-1', 'done');
    ledger.close('inst-1', 'cancelled');
    expect(seen).toHaveBeenCalledTimes(1);
    ledger.startGeneration('g2');
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    ledger.create({ id: 'inst-3', projectId: 'a', projectName: 'A', mode: 'video', source: 'button' });
    ledger.close('inst-3', 'done');
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('同時進行の記録（束 D1）', () => {
  it('B の依頼を作っても A の依頼は開いたまま。閉じた時刻は閉じた時だけ入る', () => {
    const { ledger, tick } = make();
    const a = ledger.create({ ...A, source: 'terminal', handed: true });
    tick(5);
    const b = ledger.create({ ...B, id: 'inst-2', source: 'button' });
    expect([ledger.get(a.id)?.state, ledger.get(a.id)?.closedAt]).toEqual(['open', null]);
    expect(ledger.openCount()).toBe(2);
    tick(5);
    ledger.close(b.id, 'done');
    expect(ledger.get(b.id)).toMatchObject({ state: 'done', closedAt: 1_010 });
    ledger.startGeneration('gen-2');
    expect(ledger.get(a.id)).toMatchObject({ state: 'cancelled', closedAt: 1_010 });
  });
  it('期限切れで閉じた依頼にも閉じた時刻が入る', () => {
    const { ledger, tick } = make();
    const a = ledger.create({ ...A, source: 'terminal' });
    tick(AI_REQUEST_IDLE_MS);
    expect(ledger.get(a.id)).toMatchObject({ state: 'done', closedAt: 1_000 + AI_REQUEST_IDLE_MS });
  });
  it('案件の違う書き込みは止めた記録を残す。知らない番号は null', () => {
    const { ledger, tick } = make();
    const a = ledger.create({ ...A, source: 'terminal' });
    tick(3);
    expect(denial(ledger.checkWrite(a.id, 'b')).code).toBe('REQUEST_PROJECT_MISMATCH');
    expect(ledger.get(a.id)?.blocked).toEqual({ at: 1_003, targetProjectId: 'b' });
    expect(ledger.blockWrite('r-ffffffff', 'b')).toBeNull();
  });
  it('実行の控えは同じ実行を二重に数えない', () => {
    const { ledger } = make();
    const a = ledger.create({ ...A, source: 'terminal' });
    ledger.noteRun(a.id, 'run-1'); ledger.noteRun(a.id, 'run-1'); ledger.noteRun(a.id, 'run-2');
    expect(ledger.get(a.id)?.runs).toEqual(['run-1', 'run-2']);
  });
});
