import { describe, expect, it, vi } from 'vitest';
import type { AiScreen } from '../shared/aiFocus';
import { AiFocusRegistry } from './aiFocus';
import { buttonDeliveryDraft, handleTerminalInput, hasTerminalDraft, isTerminalReport, submitsInput } from './aiTerminalInput';
import { AiRequestLedger } from './aiRequests';

const screen = (projectId: string): AiScreen => ({ projectId, projectName: projectId, mode: 'video', target: null, playheadSec: null, selection: [], materials: '' });
/** 送信待ちの貼り付けの依頼（案件ごとに 1 件・本文 12 文字）。 */
const pasted = (...projectIds: string[]) => projectIds.map((projectId, index) => ({ id: `inst-${index + 1}`, projectId, textLength: 12 }));

describe('端末の送信（Enter）の検出', () => {
  it('打った Enter は送信。貼り付けの中の改行と Alt+Enter は送信に数えない', () => {
    expect(submitsInput('\r')).toBe(true);
    expect(submitsInput('冒頭を詰めて\r')).toBe(true);
    expect(submitsInput('abc')).toBe(false);
    expect(submitsInput('\x1b[200~1 行目\r2 行目\x1b[201~')).toBe(false);
    expect(submitsInput('\x1b[200~貼った\x1b[201~\r')).toBe(true);
    expect(submitsInput('\x1b\r')).toBe(false);
  });
  it('送信の時だけ、その時の主画面の状況を依頼時点にする', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted()) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    handleTerminalInput('冒頭を', { focus, inbox });
    expect(focus.request()).toBeNull();
    handleTerminalInput('詰めて\r', { focus, inbox });
    expect(focus.request()).toMatchObject({ projectId: 'a', mode: 'video' });
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('b') });
    handleTerminalInput('x', { focus, inbox });
    expect(focus.request()?.projectId).toBe('a');
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
  });
  it('依頼の後に別案件へ移って押した Enter（許可の確認など）は、依頼時点を広げず貼り付けも作業中にしない', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    handleTerminalInput('\r', { focus, inbox });
    expect(focus.request()).toBeNull();
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('a') });
    handleTerminalInput('\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('a');
    expect(inbox.markPastedSubmitted).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['Ctrl+U', '\x15'],
    ['Ctrl+C', '\x03'],
    ['貼った文字数ぶんの削除キー', '\x7f'.repeat(12)],
  ])('貼った依頼を %s で消してから別案件の画面で打った依頼は、依頼時点を更新し貼った依頼を送られなかった扱いにする', (_label, clear) => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    handleTerminalInput(clear, { focus, inbox });
    handleTerminalInput('冒頭を詰めて\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('b');
    expect(inbox.supersedePasted).toHaveBeenCalledTimes(1);
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
  });
  it('貼った依頼に書き足して別案件の画面で送ると、送られた扱いにするが依頼時点は別案件へ動かさない（Codex P2）', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    handleTerminalInput('もっと派手に', { focus, inbox });
    handleTerminalInput('\x7f\x7f', { focus, inbox });
    handleTerminalInput('\r', { focus, inbox });
    expect(focus.request()).toBeNull();
    expect(inbox.markPastedSubmitted).toHaveBeenCalledTimes(1);
    expect(inbox.supersedePasted).not.toHaveBeenCalled();
    // 送った後は送信待ちが無い。AI の確かめに文字で答えた Enter で、今の画面の案件が依頼時点になる（行き止まりにしない）
    inbox.pendingPasted.mockReturnValue(pasted());
    handleTerminalInput('はい\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('b');
  });
  it('貼った依頼を消した後に文字の無い Enter を挟んでも、消した記録は残る（Codex 再レビュー P2）', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    handleTerminalInput('\x15', { focus, inbox });
    handleTerminalInput('\r', { focus, inbox });
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
    handleTerminalInput('冒頭を詰めて\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('b');
    expect(inbox.supersedePasted).toHaveBeenCalledTimes(1);
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
  });
  it('消したかどうかの数え方は、新しく貼った依頼ごとにやり直す', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    handleTerminalInput('\x15', { focus, inbox });
    inbox.pendingPasted.mockReturnValue([{ id: 'inst-9', projectId: 'a', textLength: 12 }]);
    handleTerminalInput('足す\r', { focus, inbox });
    expect(focus.request()).toBeNull();
    expect(inbox.markPastedSubmitted).toHaveBeenCalledTimes(1);
    expect(inbox.supersedePasted).not.toHaveBeenCalled();
  });
  it('文字を打った Enter は毎回依頼時点を更新し、文字の無い Enter（許可の確認）は動かさない', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted()) };
    let now = 1000;
    const focus = new AiFocusRegistry(() => now, 15000);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    handleTerminalInput('\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('a');
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('b') });
    handleTerminalInput('\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('a');
    now = 2000;
    handleTerminalInput('冒', { focus, inbox });
    handleTerminalInput('頭\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('b');
    focus.beat({ pageId: 'page-aaaa', seq: 3, screen: screen('c') });
    handleTerminalInput('\x1b[A\r', { focus, inbox });
    expect(focus.request()?.projectId).toBe('b');
  });
});

describe('端末の書きかけ（編集指示の送り方の条件 2）', () => {
  it('前の送信の後に文字を打ったかを返す。矢印や貼り付けの外の制御文字は数えない', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted()) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    expect(hasTerminalDraft(focus)).toBe(false);
    handleTerminalInput('\x1b[A', { focus, inbox });
    expect(hasTerminalDraft(focus)).toBe(false);
    handleTerminalInput('冒頭を', { focus, inbox });
    expect(hasTerminalDraft(focus)).toBe(true);
    handleTerminalInput('\r', { focus, inbox });
    expect(hasTerminalDraft(focus)).toBe(false);
  });
});

describe('入力欄に何かが入ったか（編集指示の Enter の守り）', () => {
  it('種類を問わずすべての入力を知らせる。末尾が送信の Enter の入力だけ「送信」として知らせる', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted()) };
    const focus = new AiFocusRegistry(() => 1000, 15000), input = { noteInput: vi.fn() };
    const inputs: Array<[string, boolean]> = [['\x1b[A', false], ['\x16', false], ['\x1b', false], ['\x7f\x7f', false], ['\x15', false], ['\x03', false],
      ['冒頭を', false], ['\x1b[200~貼った\x1b[201~', false], ['\x1b\r', false], ['abc\rdef', false], ['\r', true], ['詰めて\r', true]];
    for (const [data] of inputs) handleTerminalInput(data, { focus, inbox, input });
    expect(input.noteInput.mock.calls.map(call => call[0])).toEqual(inputs.map(([, submit]) => submit));
    // 画面のボタンの依頼の届け方（設計 3.3）のために、文字の有無と、確認の画面を閉じる入力（Enter・Esc）かも添える。
    expect(input.noteInput.mock.calls.map(call => [call[1].text, call[1].closes])).toEqual([[false, false], [false, false], [false, true], [false, false], [false, false], [false, false],
      [true, false], [true, false], [false, false], [true, true], [false, true], [true, true]]);
  });
});

/** xterm.js（@xterm/xterm 6.0.0）がアプリの問い合わせ・設定に応じて自動で送る報告の実際の形。 */
const REPORTS = ['\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?12;40R', '\x1b[?1;2c', '\x1b[?6c', '\x1b[>0;276;0c', '\x1b[?2004;1$y', '\x1b[4;2$y', '\x1b[?1u',
  '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\', '\x1b]10;rgb:ffff/ffff/ffff\x07', '\x1b]12;rgb:ffff/ffff/ffff\x1b\\', '\x1b]4;1;rgb:cdcd/0000/0000\x1b\\', '\x1b[I\x1b]11;rgb:0/0/0\x1b\\'];
/** キー・マウス・報告とキーの混ざり（数える）。Ctrl+F3 はカーソル位置の報告と同じ形（ESC[1;5R）だがキーなので数える。 */
const KEYS = ['\x1b[A', '\x16', '\x1b', '\x1b[97u', '\x1b[97;5u', '\x1b[<0;10;5M', '\x1b[M !!', '\x1b[1;5R', '\x1b[1;9R', '\x1b[1;16R', 'a\x1b[I', '\x1b[Ia', '\x1b]11;rgb:0/0/0', '\x1b[200~x\x1b[201~'];
describe('端末が自動で送る報告（入力の記録に数えない）', () => {
  it('報告だけで出来た入力を見分ける。キー・マウス・混ざったものは報告ではない', () => {
    for (const data of REPORTS) expect(isTerminalReport(data), JSON.stringify(data)).toBe(true);
    for (const data of KEYS) expect(isTerminalReport(data), JSON.stringify(data)).toBe(false);
  });
  it('報告は入力欄の記録にも書きかけにも数えない。キーと混ざっていたら数える', () => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted()) };
    const focus = new AiFocusRegistry(() => 1000, 15000), input = { noteInput: vi.fn() };
    for (const data of REPORTS) handleTerminalInput(data, { focus, inbox, input });
    expect(input.noteInput).not.toHaveBeenCalled();
    expect(hasTerminalDraft(focus)).toBe(false);
    for (const data of KEYS) handleTerminalInput(data, { focus, inbox, input });
    expect(input.noteInput).toHaveBeenCalledTimes(KEYS.length);
  });
});


describe('フックの無い AI（Codex）: 端末の送信で依頼の台帳に依頼を作る（設計 3.1）', () => {
  const setup = (hooks: boolean, pending: ReturnType<typeof pasted> = []) => {
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pending) };
    const focus = new AiFocusRegistry(() => 1000, 15000);
    const requests = new AiRequestLedger(() => 1000); requests.startGeneration('codex-1');
    const send = (data: string) => handleTerminalInput(data, { focus, inbox, requests, hooks: () => hooks });
    return { inbox, focus, requests, send };
  };
  it('文字を打って送ると、その時の主画面の案件で、まだ AI に渡していない端末の依頼を作る', () => {
    const { focus, requests, send } = setup(false);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('冒頭を詰めて\r');
    expect(requests.list()).toEqual([expect.objectContaining({ projectId: 'a', mode: 'video', source: 'terminal', handed: false, generation: 'codex-1' })]);
  });
  it('フックのある AI（Claude）は、送信のフックで作るので Enter では作らない（二重に作らない）', () => {
    const { focus, requests, send } = setup(true);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('冒頭を詰めて\r');
    expect(requests.list()).toEqual([]);
  });
  it('文字の無い Enter（許可や選択への答え）・ホームでの送信は依頼にしない', () => {
    const { focus, requests, send } = setup(false);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\r');
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: null });
    send('ホームで打った\r');
    expect(requests.list()).toEqual([]);
  });
  it('貼ったボタンの依頼の送信は、新しい依頼を作らない（ボタンの依頼は貼った時に作ってある）', () => {
    const { focus, requests, send } = setup(false, pasted('a'));
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\r');
    send('書き足し\r');
    expect(requests.list()).toEqual([]);
  });
  it('貼った依頼を消してから別の案件の画面で打った依頼は、今の案件で依頼を作る。消したと分からない時は作らない', () => {
    const cleared = setup(false, pasted('a'));
    cleared.focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    cleared.send('\x15');
    cleared.send('冒頭を詰めて\r');
    expect(cleared.requests.list()).toEqual([expect.objectContaining({ projectId: 'b', source: 'terminal' })]);
    const appended = setup(false, pasted('a'));
    appended.focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('b') });
    appended.send('書き足し\r');
    expect(appended.requests.list()).toEqual([]);
  });
  it('貼った依頼を同じ案件のまま消して別の依頼を打った時も、貼った依頼を取り下げて新しい依頼を作る（M1 の Codex P2 の 1）', () => {
    const { inbox, focus, requests, send } = setup(false, pasted('a'));
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\x15');
    send('別の依頼を打った\r');
    expect(inbox.supersedePasted).toHaveBeenCalledTimes(1);
    expect(inbox.markPastedSubmitted).not.toHaveBeenCalled();
    expect(requests.list()).toEqual([expect.objectContaining({ projectId: 'a', source: 'terminal', handed: false })]);
  });
  it('フックのある AI でも、同じ案件で消して打ち直した時は貼った依頼を取り下げる（依頼は送信のフックが作る）', () => {
    const { inbox, focus, requests, send } = setup(true, pasted('a'));
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\x15');
    send('別の依頼を打った\r');
    expect(inbox.supersedePasted).toHaveBeenCalledTimes(1);
    expect(requests.list()).toEqual([]);
  });
  it('履歴から呼び出して送った依頼（矢印 → Enter）は、Enter の時の主画面を控え、context で依頼にできる（M1 の Codex P2 の 2）', () => {
    const { focus, requests, send } = setup(false);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\x1b[A');
    send('\r');
    expect(requests.list()).toEqual([]);
    focus.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('b') });
    expect(requests.handBareSubmit()).toMatchObject({ projectId: 'a', source: 'terminal', handed: true });
  });
  it('控えの後に文字を打った送信が来たら、控えは捨てる（そちらで依頼ができる）', () => {
    const { focus, requests, send } = setup(false);
    focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    send('\x1b[A\r');
    send('冒頭を詰めて\r');
    expect(requests.list()).toHaveLength(1);
    requests.handNextTerminal();
    requests.close(requests.list()[0]!.id, 'done');
    expect(requests.handBareSubmit()).toBeNull();
  });
  it('開いている依頼がある間の文字の無い Enter（許可や選択への答え）と、フックのある AI の Enter は控えない', () => {
    const open = setup(false);
    open.focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    open.send('冒頭を詰めて\r');
    open.send('\r');
    open.requests.close(open.requests.list()[0]!.id, 'done');
    expect(open.requests.handBareSubmit()).toBeNull();
    const hooked = setup(true);
    hooked.focus.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    hooked.send('\x1b[A\r');
    expect(hooked.requests.handBareSubmit()).toBeNull();
  });
});

describe('サーバーが届けた依頼の送信の Enter（設計 3.3）', () => {
  it('serverSubmit を付けた Enter は、入力欄の記録にサーバーの送信として渡す', () => {
    const focus = new AiFocusRegistry(() => 1000, 15000), input = { noteInput: vi.fn() };
    const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => pasted('a')) };
    handleTerminalInput('\r', { focus, inbox, input }, { serverSubmit: true });
    expect(input.noteInput.mock.calls).toEqual([[true, { serverSubmit: true, text: false, closes: true }]]);
  });
});

describe('画面のボタンの依頼を届ける前の書きかけ（フックの無い AI は、文字の無い入力も数える）', () => {
  const inbox = { markPastedSubmitted: vi.fn(() => []), supersedePasted: vi.fn(() => []), pendingPasted: vi.fn(() => []) };
  it('フックの無い AI（Codex）: 履歴の呼び出し（矢印）だけでも書きかけ。入力欄に前の文が戻っているかもしれない', () => {
    const focus = new AiFocusRegistry(() => 1000, 15000);
    expect(buttonDeliveryDraft(focus, false)).toBe(false);
    handleTerminalInput('\x1b[A', { focus, inbox });
    expect(hasTerminalDraft(focus)).toBe(false);
    expect(buttonDeliveryDraft(focus, false)).toBe(true);
    handleTerminalInput('\r', { focus, inbox });
    expect(buttonDeliveryDraft(focus, false)).toBe(false);
  });
  it('フックのある AI（Claude）: 矢印だけでは書きかけにしない（入力欄が空かは、フックの記録で見る）', () => {
    const focus = new AiFocusRegistry(() => 1000, 15000);
    handleTerminalInput('\x1b[A', { focus, inbox });
    expect(buttonDeliveryDraft(focus, true)).toBe(false);
    handleTerminalInput('冒頭を', { focus, inbox });
    expect(buttonDeliveryDraft(focus, true)).toBe(true);
  });
  it('端末が自動で送る報告（フォーカスなど）は数えない', () => {
    const focus = new AiFocusRegistry(() => 1000, 15000);
    handleTerminalInput('\x1b[I', { focus, inbox });
    expect(buttonDeliveryDraft(focus, false)).toBe(false);
  });
});
