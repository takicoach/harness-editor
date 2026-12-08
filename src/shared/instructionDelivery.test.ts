import { describe, expect, it } from 'vitest';
import { instructionStateView } from './instructionDelivery';

describe('依頼の状態の表示（待っている／届いた／作業中／終わった）', () => {
  it.each([
    ['受け付けた直後', { status: 'pending', delivery: { state: 'waiting', reason: null, submitted: false } }, '待っています', '届ける順番を待っています', false],
    ['確認の画面', { status: 'pending', delivery: { state: 'waiting', reason: 'permission', submitted: false } }, '待っています', 'AI が確認を待っています。AI タブで答えてください', false],
    ['前の依頼（今すぐ届けるを出す）', { status: 'pending', delivery: { state: 'waiting', reason: 'previous', submitted: false } }, '待っています', '前の依頼が終わるのを待っています', true],
    ['書きかけ', { status: 'pending', delivery: { state: 'waiting', reason: 'draft', submitted: false } }, '待っています', '入力欄に書きかけがあります。AI タブで確かめてください', false],
    ['状態が分からない', { status: 'pending', delivery: { state: 'waiting', reason: 'unknown', submitted: false } }, '待っています', 'AI の様子が分からないため、待っています。AI タブで AI が動いているか確かめてください', false],
    ['送信まで送った', { status: 'pending', delivery: { state: 'delivered', reason: null, submitted: true } }, '届きました', 'AI に届きました', false],
    ['入れたが Enter は利用者', { status: 'pending', delivery: { state: 'delivered', reason: null, submitted: false } }, '送信待ち（AI タブで Enter）', 'AI の入力欄に入れました。AI タブで Enter を押して送ってください', false],
    ['貼るだけの古い記録', { status: 'pending' }, '送信待ち（AI タブで Enter）', null, false],
    ['作業中', { status: 'processing', delivery: { state: 'delivered', reason: null, submitted: true } }, '作業中', null, false],
    ['終わった', { status: 'done' }, '終わりました', null, false],
    ['失敗', { status: 'failed', delivery: { state: 'waiting', reason: 'previous', submitted: false } }, '失敗', null, false],
  ] as const)('%s', (_label, record, label, message, canForce) => {
    expect(instructionStateView(record as never)).toEqual({ label, message, canForce });
  });
});
