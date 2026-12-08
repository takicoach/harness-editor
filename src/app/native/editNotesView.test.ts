// src/app/native/editNotesView.test.ts
import { describe, expect, it } from 'vitest';
import type { EditNote } from '../../core/sequence/model';
import type { EditNoteRequestView } from '../../shared/editNotes';
import { rational as r } from '../../core/sequence/time';
import { DOCK_SCROLL_START, activeRequestId, dockTabFor, nextDockScroll, CUT_PLAYHEAD_REASON, CUT_SOURCE_REASON, NOT_FINISH_REASON, editNoteFlags, editNoteInsertPoint, editNoteProgress, formatNoteTime, notePillWidth, numberedEditNotesWithDraft, packNotePills, NOTE_PILL_TEXT_MAX } from './editNotesView';

const base = { mode: 'finish', inclusive: false, inclusivePoint: null, cutSourceActive: false, frame: 120, sequenceEndFrame: 300 };
const note = (patch: Partial<EditNote>): EditNote => ({ id: 'n', text: 't', createdAt: '2026-10-16T01:02:03.000Z', updatedAt: '2026-10-16T01:02:03.000Z',
  version: 1, status: 'open', frame: 0, resolution: 'exact', anchor: { clipOccurrenceId: 'c', sourceAssetId: 'a', sourceTime: r(0) }, ...patch });
describe('指示を足せる位置', () => {
  it('仕上げの再生位置を、動画の最後のコマまでに収めて返す', () => {
    expect(editNoteInsertPoint(base)).toEqual({ ok: true, frame: 120 });
    expect(editNoteInsertPoint({ ...base, frame: 400 })).toEqual({ ok: true, frame: 299 });
  });
  it('「カット区間も再生」で再生ヘッドがカットした部分にある時は足せない。完成の時刻なら足せる', () => {
    expect(editNoteInsertPoint({ ...base, inclusive: true, inclusivePoint: { kind: 'archived', entryId: 'e', localFrame: 3 } })).toEqual({ ok: false, reason: CUT_PLAYHEAD_REASON });
    expect(editNoteInsertPoint({ ...base, inclusive: true, inclusivePoint: { kind: 'live', frame: 90 } })).toEqual({ ok: true, frame: 90 });
  });
  it('カット前の確認中と、仕上げ以外では足せない', () => {
    expect(editNoteInsertPoint({ ...base, cutSourceActive: true })).toEqual({ ok: false, reason: CUT_SOURCE_REASON });
    expect(editNoteInsertPoint({ ...base, mode: 'edit' })).toEqual({ ok: false, reason: NOT_FINISH_REASON });
  });
});
describe('表示', () => {
  it('時刻は m:ss（1 時間以上は h:mm:ss）', () => {
    expect(formatNoteTime(15 * 30, r(30))).toBe('0:15');
    expect(formatNoteTime(47 * 30 + 29, r(30))).toBe('0:47');
    expect(formatNoteTime(3725 * 30, r(30))).toBe('1:02:05');
  });
  it('位置が特定できない（lost・ambiguous）と、依頼の後に変更あり（今の依頼の open）を見分ける', () => {
    expect(editNoteFlags(note({ resolution: 'lost' }), null)).toEqual({ unplaced: true, changedAfterRequest: false });
    expect(editNoteFlags(note({ resolution: 'ambiguous' }), null).unplaced).toBe(true);
    expect(editNoteFlags(note({ aiRequestId: 'enr-1' }), 'enr-1')).toEqual({ unplaced: false, changedAfterRequest: true });
    expect(editNoteFlags(note({ aiRequestId: 'enr-1' }), 'enr-2').changedAfterRequest).toBe(false);
    // AI が理由つきで返した指示（open・aiSummary あり）は書き直しではない（サーバーの harness-editor notes read と同じ見分け方）
    expect(editNoteFlags(note({ aiRequestId: 'enr-1', aiSummary: '位置が特定できないため直していません' }), 'enr-1').changedAfterRequest).toBe(false);
  });
  it('終わった依頼（取り消し・すべて返った・元に戻されたか書き直された）は今の依頼にしない', () => {
    const view = (state: EditNoteRequestView['state']): EditNoteRequestView => ({ id: 'enr-1', projectId: 'p1', state, action: 'submitted', reason: null, message: '', noteIds: [], remaining: 0 });
    expect(['sent', 'queued', 'stalled', 'launching', 'cancelled', 'done', 'reverted'].map(state => activeRequestId(view(state as EditNoteRequestView['state']))))
      .toEqual(['enr-1', 'enr-1', 'enr-1', 'enr-1', null, null, null]);
  });
  it('AI タブの進み具合は今の依頼の指示を数える', () => {
    const doc = { editNotes: [note({ id: 'a', status: 'ai-done', aiRequestId: 'enr-1' }), note({ id: 'b', status: 'requested', aiRequestId: 'enr-1' }), note({ id: 'c' })] };
    expect(editNoteProgress(doc, null)).toEqual({ total: 2, done: 1 });
    expect(editNoteProgress({ editNotes: [note({ id: 'c' })] }, null)).toBeNull();
  });
});
describe('右の欄の戻り先', () => {
  it('指示タブは仕上げ専用。編集・確認では調整に戻し、右の欄を空白にしない', () => {
    expect(dockTabFor('notes', 'edit')).toBe('properties');
    expect(dockTabFor('notes', 'review')).toBe('properties');
    expect(dockTabFor('notes', 'finish')).toBe('notes');
    expect(dockTabFor('transcript', 'edit')).toBe('transcript');
  });
});

describe('書いている途中の仮の点を含めた番号', () => {
  const doc = { editNotes: [note({ id: 'a', frame: 30 }), note({ id: 'b', frame: 60 }), note({ id: 'c', frame: 90 })] };
  const view = (frame: number | null) => { const out = numberedEditNotesWithDraft(doc, frame); return [out.draft?.number ?? null, out.notes.map(item => `${item.note.id}${item.number}`)]; };
  it('先頭・途中・末尾では、仮の点の後ろの指示の番号が 1 つ繰り下がる', () => {
    expect(view(10)).toEqual([1, ['a2', 'b3', 'c4']]);
    expect(view(45)).toEqual([2, ['a1', 'b3', 'c4']]);
    expect(view(120)).toEqual([4, ['a1', 'b2', 'c3']]);
  });
  it('同じコマに指示があれば、仮の点はその後ろ（確定すると既存の後ろに並ぶ規則と同じ）', () => {
    expect(view(60)).toEqual([3, ['a1', 'b2', 'c4']]);
  });
  it('仮の点が無ければ今の番号のまま', () => {
    expect(view(null)).toEqual([null, ['a1', 'b2', 'c3']]);
  });
});

describe('指示の一覧（タイムラインを切り替えた表示）の吹き出し', () => {
  it('測れない時は全角 12px・半角 7px で見積もり、長い文は上限で止める。対応済みの印の分だけ広げる', () => {
    expect(notePillWidth('強調して')).toBe(48 + 48);
    expect(notePillWidth('BGM 10')).toBe(48 + 42);
    expect(notePillWidth('あ'.repeat(100))).toBe(48 + NOTE_PILL_TEXT_MAX);
    expect(notePillWidth('強調して', '✓ 済')).toBe(48 + 48 + 31 + 6);
  });
  it('測れる時は測った幅を使う（上限は同じ）', () => {
    const measure = (text: string) => text.length * 10;
    expect(notePillWidth('BGM を下げて', undefined, measure)).toBe(48 + 80);
    expect(notePillWidth('あ'.repeat(100), '✓ 済', measure)).toBe(48 + NOTE_PILL_TEXT_MAX + 30 + 6);
  });
  const pill = (key: string, left: number, width: number) => ({ key, left, width });
  const rows = (items: ReturnType<typeof pill>[]) => packNotePills(items).map(({ item, row }) => `${item.key}${row}`);
  it('前の吹き出しと重なる時だけ下の段へ。空いた段があれば上に詰める', () => {
    expect(rows([pill('a', 0, 100), pill('b', 50, 100), pill('c', 120, 50), pill('d', 160, 50)])).toEqual(['a0', 'b1', 'c0', 'd1']);
  });
  it('間は 8px 空ける。ちょうど 8px なら同じ段', () => {
    expect(rows([pill('a', 0, 100), pill('b', 108, 10), pill('c', 125, 10)])).toEqual(['a0', 'b0', 'c1']);
  });
  it('左から順に置く。同じ位置は渡した順（番号の順）', () => {
    expect(rows([pill('b', 200, 50), pill('a', 0, 50), pill('c', 200, 50)])).toEqual(['a0', 'b0', 'c1']);
  });
});

describe('上の欄の Dock（一覧の送りで隠す・出す）', () => {
  const run = (tops: number[]) => tops.reduce((state, top) => nextDockScroll(state, top), DOCK_SCROLL_START).hidden;
  it('下へ 12px 送ると隠し、上へ 12px 戻すと出す', () => {
    expect(run([20])).toBe(true);
    expect(run([20, 30, 40, 28])).toBe(false);
  });
  it('小さな揺れ（同じ向きに 12px 未満）では動かさない', () => {
    expect(run([40, 20, 25, 30])).toBe(false);
    expect(run([40, 20, 25, 30, 33])).toBe(true);
    expect(run([40, 34, 39, 33])).toBe(true);
  });
  it('向きが変わったら距離を数え直す', () => {
    expect(run([40, 34, 44, 50])).toBe(true);
    expect(run([40, 46, 41])).toBe(true);
  });
  it('一覧の先頭（8px 以内）では必ず出す', () => {
    expect(run([40, 8])).toBe(false);
    expect(run([40, 0])).toBe(false);
  });
});
