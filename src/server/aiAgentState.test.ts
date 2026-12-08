// src/server/aiAgentState.test.ts
import { describe, expect, it } from 'vitest';
import { AiAgentStateRegistry, parseAiHookBody, type AiHookEvent, type AiHookPayload } from './aiAgentState';

describe('AI の状態（hooks の知らせ）', () => {
  it('作業中・入力待ち・許可の確認待ちを知らせで追う。知らせが 1 件も無い間は分からない', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    expect(state.knownPhase('sid-1')).toBeNull();
    state.receive('sid-1', 'SessionStart', { source: 'startup' });
    expect(state.knownPhase('sid-1')).toBe('working');
    state.receive('sid-1', 'Stop', {});
    expect(state.knownPhase('sid-1')).toBe('idle');
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.knownPhase('sid-1')).toBe('working');
    state.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    expect(state.knownPhase('sid-1')).toBe('permission');
    // 確認の後に入力が 1 つも無い idle_prompt は、確認画面がまだ開いているとみなす（Enter が既定の Yes を選ばないように）
    state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
    expect(state.knownPhase('sid-1')).toBe('permission');
    state.noteInput();
    state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
    expect(state.knownPhase('sid-1')).toBe('idle');
    state.receive('sid-1', 'Notification', { message: 'Claude needs your permission to use Bash' });
    expect(state.knownPhase('sid-1')).toBe('permission');
  });
  it('確認・選択の画面の知らせ（PermissionRequest・elicitation・agent_needs_input）は許可の確認待ちにする', () => {
    const notices: Array<[AiHookEvent, AiHookPayload]> = [['PermissionRequest', {}],
      ...['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'].map((type): [AiHookEvent, AiHookPayload] => ['Notification', { notification_type: type }])];
    for (const [event, payload] of notices) {
      const state = new AiAgentStateRegistry(() => 1000);
      state.started('sid-1', true, true);
      state.receive('sid-1', 'UserPromptSubmit', {});
      state.receive('sid-1', event, payload);
      expect(state.knownPhase('sid-1'), `${event} ${payload.notification_type ?? ''}`).toBe('permission');
      state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
      expect(state.knownPhase('sid-1'), `${event} ${payload.notification_type ?? ''} の後の idle_prompt`).toBe('permission');
    }
  });
  it('idle_prompt で入力待ちに戻した時（作業中から・確認の後に入力があった）は、入力欄を空と言えなくし、控えた送信も捨てる', () => {
    for (const before of ['working', 'permission-then-input'] as const) {
      const state = new AiAgentStateRegistry(() => 1000);
      state.started('sid-1', true, true);
      state.receive('sid-1', 'Stop', {});
      state.noteInput(true);
      state.receive('sid-1', 'UserPromptSubmit', {});
      expect(state.inputMark('sid-1')?.clean).toBe(true);
      if (before === 'permission-then-input') { state.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' }); state.noteInput(); }
      state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
      expect(state.knownPhase('sid-1'), before).toBe('idle');
      expect(state.current(), before).toMatchObject({ inputClean: false, submitSeq: null });
    }
    // 入力待ちのまま届いた idle_prompt（Stop の約 60 秒後）は入力欄の記録を変えない
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    state.receive('sid-1', 'Stop', {});
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    state.receive('sid-1', 'Stop', {});
    state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
    expect(state.inputMark('sid-1')?.clean).toBe(true);
  });
  it('送信の Enter の知らせが届く前に 2 回目の送信の Enter が来たら、控えを捨てる（遅れた知らせを後の Enter と組にしない）', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    state.receive('sid-1', 'Stop', {});
    state.noteInput(true); // 送信（知らせはまだ）
    state.noteInput(); // @sr と打つ
    state.noteInput(true); // 補完を選ぶだけの Enter（送信されない）
    state.receive('sid-1', 'UserPromptSubmit', {}); // 遅れて 1 回目の知らせ
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    // 組になった後は、ふだんの 1 回の送信→知らせで空に戻る
    state.receive('sid-1', 'Stop', {});
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(true);
  });
  it('別の端末のセッションの知らせは捨て、終了で忘れる。hooks を入れずに起動した AI は分からないまま', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', false, true);
    expect(state.receive('sid-2', 'Stop', {})).toBeNull();
    expect(state.knownPhase('sid-1')).toBeNull();
    state.receive('sid-1', 'Stop', {});
    expect(state.knownPhase('sid-2')).toBeNull();
    state.exited();
    expect(state.current()).toBeNull();
    state.started('sid-3', true, false);
    state.receive('sid-3', 'Stop', {});
    expect(state.knownPhase('sid-3')).toBeNull();
  });
  it('知らせの本文は知っている事象と短い文字だけを取り出す', () => {
    expect(parseAiHookBody({ event: 'Stop', payload: { message: 'x'.repeat(300), prompt: '秘密' } })).toEqual({ event: 'Stop', payload: { message: 'x'.repeat(200) } });
    expect(parseAiHookBody({ event: 'PreToolUse', payload: {} })).toBeNull();
    expect(parseAiHookBody('Stop')).toBeNull();
  });
  it('送信のフックの「ボタンの依頼の番号の印があったか」（pasted）は真偽だけを受ける。本文は受けない', () => {
    expect(parseAiHookBody({ event: 'UserPromptSubmit', payload: {}, pasted: false })).toEqual({ event: 'UserPromptSubmit', payload: {}, pasted: false });
    expect(parseAiHookBody({ event: 'UserPromptSubmit', payload: {}, pasted: true })).toEqual({ event: 'UserPromptSubmit', payload: {}, pasted: true });
    // 真偽でない値・送信以外の知らせの印は無かった事にする（依頼を作らない側に倒す）。
    expect(parseAiHookBody({ event: 'UserPromptSubmit', payload: {}, pasted: 'no' })).toEqual({ event: 'UserPromptSubmit', payload: {} });
    expect(parseAiHookBody({ event: 'Stop', payload: {}, pasted: false })).toEqual({ event: 'Stop', payload: {} });
  });
  it('入力欄の記録: 起動直後は空と言えず、その端末のセッションの UserPromptSubmit でだけ空になる。何か入れば空でなくなる', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    expect(state.inputMark('sid-1')).toEqual({ clean: false, seq: 0 });
    state.receive('sid-1', 'Stop', {});
    state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.receive('sid-2', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')).toEqual({ clean: true, seq: 2 });
    state.noteInput();
    expect(state.inputMark('sid-1')).toEqual({ clean: false, seq: 3 });
    expect(state.inputMark('sid-2')).toBeNull();
    state.started('sid-3', true, true);
    expect(state.inputMark('sid-3')).toEqual({ clean: false, seq: 0 });
    state.exited();
    expect(state.inputMark('sid-3')).toBeNull();
  });
  it('UserPromptSubmit で空にするのは、送信の Enter で控えた番号のあとに何も入っていない時だけ', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    for (const _ of 'abc') state.noteInput();
    state.noteInput(true);
    state.noteInput();
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.receive('sid-1', 'Stop', {});
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(true);
  });
  it('送信の Enter の番号を控えるのは入力待ちの時だけ（作業中・許可の確認待ち・分からない時の Enter の後の知らせでは空にしない）', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', true, true);
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    state.receive('sid-1', 'Stop', {});
    state.noteInput(true);
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(true);
  });
});

describe('画面のボタンの依頼を届けるための入力欄の記録（設計 3.3。boxClean）', () => {
  const known = () => { const state = new AiAgentStateRegistry(() => 1000); state.started('sid-1', false, true); state.receive('sid-1', 'SessionStart', { source: 'startup' }); return state; };
  it('起動してから端末へ何も入っていない間は空と言える。文字の入力・貼り付けで言えなくなる。今の端末のセッションでなければ言えない', () => {
    const state = known();
    expect(state.boxClean('sid-1')).toBe(true);
    expect(state.boxClean('sid-2')).toBe(false);
    state.noteInput(false, { text: true });
    expect(state.boxClean('sid-1')).toBe(false);
    const pasted = known();
    pasted.noteInput();
    expect(pasted.boxClean('sid-1')).toBe(false);
  });
  it('AI が知らせを出す前（起動の画面・信頼の確認）の文字の無い入力では空のまま。文字があれば言えない', () => {
    const state = new AiAgentStateRegistry(() => 1000);
    state.started('sid-1', false, true);
    state.noteInput(true, { text: false, closes: true });
    state.receive('sid-1', 'SessionStart', { source: 'startup' });
    expect(state.boxClean('sid-1')).toBe(true);
    const typed = new AiAgentStateRegistry(() => 1000);
    typed.started('sid-1', false, true);
    typed.noteInput(false, { text: true });
    expect(typed.boxClean('sid-1')).toBe(false);
  });
  it('確認・選択の画面への答え（開いてから最初の Enter か Esc まで）は入力欄に入らないので空のまま。答えた後の入力は言えなくする', () => {
    const state = known();
    state.receive('sid-1', 'UserPromptSubmit', {});
    state.receive('sid-1', 'PermissionRequest', {});
    state.noteInput(false, { text: false, closes: false }); // 矢印で選ぶ
    state.noteInput(true, { text: false, closes: true }); // Enter で答える
    state.receive('sid-1', 'Stop', {});
    expect(state.boxClean('sid-1')).toBe(true);
    state.receive('sid-1', 'Notification', { notification_type: 'permission_prompt' });
    state.noteInput(false, { text: false, closes: true }); // Esc で閉じた
    state.noteInput(false, { text: false, closes: false }); // その後の矢印（履歴を呼び出したかもしれない）
    state.receive('sid-1', 'Stop', {});
    expect(state.boxClean('sid-1')).toBe(false);
  });
  it('空と言えない時でも、サーバーが入れた依頼の送信の知らせ（その後に何も無い）で空に戻る。作業中のサーバーの Enter も控える', () => {
    const state = known();
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.knownPhase('sid-1')).toBe('working');
    state.noteInput(); // 貼った
    expect(state.boxClean('sid-1')).toBe(false);
    state.noteInput(true, { serverSubmit: true }); // サーバーの送信の Enter（作業中）
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.boxClean('sid-1')).toBe(true);
    expect(state.inputMark('sid-1')?.clean).toBe(true);
  });
  it('利用者の作業中の Enter（許可や選択への答えかもしれない）は今までどおり控えない', () => {
    const state = known();
    state.receive('sid-1', 'UserPromptSubmit', {});
    state.noteInput(false, { text: true });
    state.noteInput(true, { text: false, closes: true });
    state.receive('sid-1', 'UserPromptSubmit', {});
    expect(state.inputMark('sid-1')?.clean).toBe(false);
    expect(state.boxClean('sid-1')).toBe(false);
  });
  it('許可の確認待ち・状態が分からない時のサーバーの Enter は控えない', () => {
    for (const setup of [(s: AiAgentStateRegistry) => s.receive('sid-1', 'PermissionRequest', {}), () => undefined]) {
      const state = new AiAgentStateRegistry(() => 1000);
      state.started('sid-1', false, true);
      setup(state);
      state.noteInput();
      state.noteInput(true, { serverSubmit: true });
      state.receive('sid-1', 'UserPromptSubmit', {});
      expect(state.inputMark('sid-1')?.clean).toBe(false);
    }
  });
  it('入力待ちへ idle_prompt で戻った（中身に根拠が無い）時は言えなくする', () => {
    const state = known();
    state.receive('sid-1', 'UserPromptSubmit', {});
    state.receive('sid-1', 'Notification', { notification_type: 'idle_prompt' });
    expect(state.boxClean('sid-1')).toBe(false);
  });
});
