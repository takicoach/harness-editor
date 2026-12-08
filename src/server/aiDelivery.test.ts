import { describe, expect, it } from 'vitest';
import { decideAiDelivery, decideButtonDelivery, type AiDeliveryInput, type ButtonDeliveryInput } from './aiDelivery';

const base: AiDeliveryInput = { attempt: 'initial', projectId: 'p1', terminal: 'running', tool: 'claude', phase: 'idle', terminalSessionId: 'sid-1',
  requestTerminalSessionId: 'sid-1', primaryProjectId: 'p1', hasDraft: false, inputDirty: false, otherProjectProcessing: false };
describe('編集指示の送り方', () => {
  it.each([
    ['入力待ち（4 条件を満たす）', {}, 'submit', 'idle'],
    ['AI が動いていない', { terminal: 'exited' }, 'launch', 'not-running'],
    ['作業中', { phase: 'working' }, 'queue', 'working'],
    ['許可の確認待ち', { phase: 'permission' }, 'queue', 'permission'],
    ['状態が分からない（知らせがまだ無い・hooks なし）', { phase: null }, 'paste', 'unknown-state'],
    ['Codex は入力待ちに見えても Enter を送らない', { tool: 'codex' }, 'paste', 'codex'],
    ['Codex で入力欄が空と言えない時は、ほかの文が残っているかもしれない貼り方', { tool: 'codex', inputDirty: true }, 'paste', 'input-dirty'],
    ['Codex で書きかけがある時も、ほかの文が残っているかもしれない貼り方', { tool: 'codex', hasDraft: true }, 'paste', 'input-dirty'],
    // Antigravity もフックが無く状態が分からないので、Codex と同じく貼るだけ（理由の符号は「フックの無い AI」の codex）。
    ['Antigravity は入力待ちに見えても Enter を送らない', { tool: 'antigravity' }, 'paste', 'codex'],
    ['Antigravity で入力欄が空と言えない時は、ほかの文が残っているかもしれない貼り方', { tool: 'antigravity', inputDirty: true }, 'paste', 'input-dirty'],
    ['状態が分からず入力欄が空と言えない時は、ほかの文が残っているかもしれない貼り方', { phase: null, inputDirty: true }, 'paste', 'input-dirty'],
    ['状態が分からず書きかけがある時も、ほかの文が残っているかもしれない貼り方', { phase: null, hasDraft: true }, 'paste', 'input-dirty'],
    ['利用者の書きかけ', { hasDraft: true }, 'refuse', 'draft'],
    ['前の送信の後に入力欄へ何か入った（空と言えない）は貼るだけ', { inputDirty: true }, 'paste', 'input-dirty'],
    ['書きかけは入力欄の記録より先に断る', { inputDirty: true, hasDraft: true }, 'refuse', 'draft'],
    ['主画面が別の案件', { primaryProjectId: 'p2' }, 'paste', 'other-screen'],
    ['ほかの案件の依頼が作業中', { otherProjectProcessing: true }, 'paste', 'other-project-working'],
    ['保留の確かめ直し: 入力待ちに戻った', { attempt: 'retry' }, 'submit', 'idle'],
    ['保留の確かめ直し: 端末のセッションが変わった', { attempt: 'retry', terminalSessionId: 'sid-2' }, 'cancel', 'session-changed'],
    ['保留の確かめ直し: AI が終了した', { attempt: 'retry', terminal: 'exited' }, 'cancel', 'not-running'],
    ['保留の確かめ直し: 案件を閉じた・移した', { attempt: 'retry', primaryProjectId: null }, 'cancel', 'other-screen'],
    ['保留の確かめ直し: 書きかけがある間は待つ', { attempt: 'retry', hasDraft: true }, 'queue', 'draft'],
    ['保留の確かめ直し: 入力欄が空と言えなければ貼るだけ', { attempt: 'retry', inputDirty: true }, 'paste', 'input-dirty'],
  ] as const)('%s', (_label, patch, action, reason) => {
    expect(decideAiDelivery({ ...base, ...(patch as Partial<AiDeliveryInput>) })).toEqual({ action, reason });
  });
});

describe('画面のボタンの依頼を届けてよいか（道具 × 状態 × 開いている依頼 × 書きかけ）', () => {
  const claude: ButtonDeliveryInput = { tool: 'claude', phase: 'idle', inputClean: true, hasDraft: false, pastedWaiting: false, openRequests: 0, force: false };
  const codex: ButtonDeliveryInput = { ...claude, tool: 'codex', phase: null, inputClean: false };
  it.each([
    ['Claude: 入力待ちで入力欄が空', claude, {}, null],
    ['Claude: 作業中で確認の画面が無い（順番待ちに入る）', claude, { phase: 'working' }, null],
    ['Claude: 開いている依頼があっても、入力待ちなら届ける', claude, { openRequests: 2 }, null],
    ['Claude: 確認・選択の画面が出ている', claude, { phase: 'permission' }, 'permission'],
    ['Claude: 確認・選択の画面は「今すぐ届ける」でも届けない', claude, { phase: 'permission', force: true }, 'permission'],
    ['Claude: 状態が分からない', claude, { phase: null }, 'unknown'],
    ['Claude: 状態が分からない時は「今すぐ届ける」でも届けない', claude, { phase: null, force: true }, 'unknown'],
    ['Claude: 入力欄が空と言えない', claude, { inputClean: false }, 'draft'],
    ['Claude: 作業中でも入力欄が空と言えなければ待つ', claude, { phase: 'working', inputClean: false }, 'draft'],
    ['Claude: 端末に書きかけがある', claude, { hasDraft: true }, 'draft'],
    ['Claude: 貼ったまま送られていない依頼が入力欄にある', claude, { pastedWaiting: true }, 'draft'],
    ['Claude: 確認の画面は書きかけより先に知らせる', claude, { phase: 'permission', hasDraft: true }, 'permission'],
    ['Codex: 開いている依頼が無い', codex, {}, null],
    ['Codex: 開いている依頼がある', codex, { openRequests: 1 }, 'previous'],
    ['Codex: 開いている依頼があっても「今すぐ届ける」なら届ける', codex, { openRequests: 1, force: true }, null],
    ['Codex: 書きかけがある', codex, { hasDraft: true }, 'draft'],
    ['Codex: 書きかけは「今すぐ届ける」でも届けない', codex, { hasDraft: true, openRequests: 1, force: true }, 'draft'],
    ['Codex: 貼ったまま送られていない依頼は「今すぐ届ける」でも届けない', codex, { pastedWaiting: true, force: true }, 'draft'],
    ['Codex: 書きかけは前の依頼より先に知らせる', codex, { hasDraft: true, openRequests: 1 }, 'draft'],
    ['Codex: 入力欄の記録（フックが無いので常に空と言えない）は見ない', codex, { inputClean: false }, null],
    ['Antigravity: 開いている依頼が無い（Codex と同じ）', codex, { tool: 'antigravity' }, null],
    ['Antigravity: 開いている依頼がある', codex, { tool: 'antigravity', openRequests: 1 }, 'previous'],
    ['Antigravity: 「今すぐ届ける」なら届ける', codex, { tool: 'antigravity', openRequests: 1, force: true }, null],
    ['Antigravity: 確認の画面が出ている間は届けない', codex, { tool: 'antigravity', phase: 'permission' }, 'permission'],
    ['道具が分からない', claude, { tool: null }, 'unknown'],
  ] as const)('%s', (_label, start, patch, reason) => {
    const decision = decideButtonDelivery({ ...start, ...(patch as Partial<ButtonDeliveryInput>) });
    expect(decision).toEqual(reason === null ? { action: 'deliver' } : { action: 'wait', reason });
  });
});
