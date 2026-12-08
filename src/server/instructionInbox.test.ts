import { describe, expect, it, test } from 'vitest';
import { createInstructionInbox } from './instructionInbox';
import type { InstructionContext } from '../shared/types';

const CTX: InstructionContext = { frame: 30, timeSec: 1, selection: null };

function input(text: string, projectId = 'projA') {
  return { projectId, projectDir: `/abs/${projectId}`, text, context: CTX };
}

describe('createInstructionInbox（同期操作）', () => {
  it('enqueuePasted は pending の新規レコードを採番して返す', () => {
    const inbox = createInstructionInbox();
    const { record: rec, created } = inbox.enqueuePasted(input('赤にして'));
    expect(created).toBe(true);
    expect(rec.id).toBeTruthy();
    expect(rec.status).toBe('pending');
    expect(rec.text).toBe('赤にして');
    expect(rec.projectDir).toBe('/abs/projA');
    expect(rec.reply).toBeNull();
  });

  it('updateStatus は状態と返答を更新する（送信で作業中にした後）', () => {
    const inbox = createInstructionInbox();
    const { record: a } = inbox.enqueuePasted(input('x'));
    inbox.markPastedSubmitted(); // pending→processing（端末で送信された）
    const updated = inbox.updateStatus(a.id, 'done', '完了しました');
    expect(updated?.status).toBe('done');
    expect(updated?.reply).toBe('完了しました');
    expect(inbox.updateStatus('missing', 'done')).toBeNull();
  });

  it('list は projectId で絞り、作成順で返す', () => {
    const inbox = createInstructionInbox();
    inbox.enqueuePasted(input('a1', 'projA'));
    inbox.enqueuePasted(input('b1', 'projB'));
    inbox.enqueuePasted(input('a2', 'projA'));
    expect(inbox.list('projA').map((r) => r.text)).toEqual(['a1', 'a2']);
    expect(inbox.list('projB').map((r) => r.text)).toEqual(['b1']);
  });
});

import { validateInstructionInput } from './instructionInbox';
import { HttpError } from './http';

describe('validateInstructionInput', () => {
  const okCtx = { frame: 10, timeSec: 0.33, selection: null };

  it('オブジェクトでない本文を 400 で弾く', () => {
    expect(() => validateInstructionInput(null)).toThrow(HttpError);
    expect(() => validateInstructionInput('x')).toThrow(HttpError);
  });

  it('projectId / text が空だと 400', () => {
    expect(() => validateInstructionInput({ projectId: '', text: 'a', context: okCtx })).toThrow(/projectId/);
    expect(() => validateInstructionInput({ projectId: 'p', text: '', context: okCtx })).toThrow(/text/);
  });

  it('context.frame が数値でないと 400', () => {
    expect(() => validateInstructionInput({ projectId: 'p', text: 'a', context: { ...okCtx, frame: 'x' } })).toThrow(/context/);
  });

  it('selection は null か {kind,id} のみ許可', () => {
    expect(() => validateInstructionInput({ projectId: 'p', text: 'a', context: { frame: 0, timeSec: 0, selection: { kind: 'telop', id: 't1' } } })).not.toThrow();
    expect(() => validateInstructionInput({ projectId: 'p', text: 'a', context: { frame: 0, timeSec: 0, selection: { kind: 'bogus', id: 't1' } } })).toThrow(/selection/);
  });

  it('正常入力を InstructionInput として返す', () => {
    const parsed = validateInstructionInput({ projectId: 'p', text: '赤にして', context: okCtx });
    expect(parsed.projectId).toBe('p');
    expect(parsed.text).toBe('赤にして');
    expect(parsed.context.selection).toBeNull();
  });
});

describe('遷移ガード', () => {
  test('打ち切り後の遅延 done を拒否・二重の打ち切りを拒否', () => {
    const inbox = createInstructionInbox();
    const { record: r } = inbox.enqueuePasted(input('x', 'A'));
    inbox.markPastedSubmitted();
    expect(inbox.abort(r.id)?.status).toBe('failed');
    expect(inbox.updateStatus(r.id, 'done', '遅延報告')).toBeNull();  // failed→done 反転不可
    const [record] = inbox.list('A');
    expect(record?.status).toBe('failed');
    expect(inbox.abort(r.id)).toBeNull();                              // failed への abort 不可
  });
});

describe('hasProcessing（プロジェクト削除の busy 判定・I-1）', () => {
  it('pending だけでは processing 中とみなさない（送信前は誰も書いていない）', () => {
    const inbox = createInstructionInbox();
    inbox.enqueuePasted(input('赤にして', 'A'));
    expect(inbox.hasProcessing('A')).toBe(false);
  });

  it('送信済み（processing）のプロジェクトは true・別プロジェクトは false', () => {
    const inbox = createInstructionInbox();
    inbox.enqueuePasted(input('赤にして', 'A'));
    inbox.markPastedSubmitted();
    expect(inbox.hasProcessing('A')).toBe(true);
    expect(inbox.hasProcessing('B')).toBe(false);
  });

  it('done / failed へ報告されたら false へ戻る', () => {
    const inbox = createInstructionInbox();
    const { record: a } = inbox.enqueuePasted(input('赤にして', 'A'));
    inbox.markPastedSubmitted();
    inbox.updateStatus(a.id, 'done', 'ok');
    expect(inbox.hasProcessing('A')).toBe(false);
  });
});
