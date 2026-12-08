import { describe, expect, it } from 'vitest';
import { applySequenceCommand, extractSequenceWindow, type SequenceCommand } from './commands';
import { fixture } from './fixtures';
import { MAX_EDIT_NOTES, lastNoteFrame, markerForShortcutRemoval, numberedEditNotes, withoutEditNotes } from './editNotes';
import type { SequenceDocument } from './model';
import { ScenePlan } from './scenePlan';
import { SequenceSession } from './session';
import { parseSequence, sequenceContentBytes, serializeSequence, validateSequenceDocument } from './validate';
import { rational as r } from './time';

const AT = '2026-10-16T01:02:03.000Z', LATER = '2026-10-16T01:09:00.000Z';
const STALE = 'harness-editor notes read で読み直して';
function base(): SequenceDocument { const doc = fixture(); doc.main = { videoTrackId: 'v1' }; return doc; }
const run = (doc: SequenceDocument, command: SequenceCommand) => applySequenceCommand(doc, command);
const add = (doc: SequenceDocument, frame: number, text = `指示 ${frame}`, at = AT) => run(doc, { type: 'add-edit-note', text, frame, at });
const only = (doc: SequenceDocument) => doc.editNotes![0]!;
const requested = () => { const doc = add(base(), 45); return run(doc, { type: 'set-edit-note-status', noteId: only(doc).id, status: 'requested', requestId: 'enr-1', version: 1 }); };

describe('指示の命令', () => {
  it('loads the intermediate development document by migrating the explicit marker origin', () => {
    const document = add(base(), 42, '残す指示');
    const raw = { ...document, editNotes: [{ ...only(document), origin: 'marker' }] };
    const restored = parseSequence(JSON.stringify(raw));
    expect(restored.editNotes).toEqual(document.editNotes);
    expect(restored.markerNoteIds).toEqual([only(document).id]);
    expect(markerForShortcutRemoval(restored, 42)).toEqual({ kind: 'remove',noteId:only(document).id });
    expect(serializeSequence(restored)).not.toContain('"origin":"marker"');
  });
  it('removes by shortcut only an unedited marker created as a marker, and refuses ambiguous frames', () => {
    const marker = run(base(), { type: 'add-edit-note', text: 'マーカー', frame: 45, at: AT, marker: {} });
    const plain = add(base(), 45, 'マーカー');
    const updated = run(marker, { type: 'update-edit-note', noteId: only(marker).id, text: '書き直した指示', at: LATER });
    const requestedMarker = run(marker, { type: 'set-edit-note-status', noteId: only(marker).id, status: 'requested', requestId: 'request-1', version: 1 });
    expect(markerForShortcutRemoval(marker, 45)).toEqual({ kind: 'remove', noteId: only(marker).id });
    expect(markerForShortcutRemoval(plain, 45)).toEqual({ kind: 'unclassified' });
    expect(markerForShortcutRemoval(updated, 45)).toBeNull();
    expect(markerForShortcutRemoval(requestedMarker, 45)).toBeNull();
    expect(markerForShortcutRemoval(add(marker, 45), 45)).toEqual({ kind: 'ambiguous' });
    expect(markerForShortcutRemoval({markerNoteIds:marker.markerNoteIds}, 45)).toBeNull();
  });
  it('saves marker details by note ID without changing the note payload or render document', () => {
    const before=add(base(),45);
    const note=only(before);
    const marker={color:'teal' as const,durationFrames:30,comment:'確認用'};
    const after=run(before,{type:'update-edit-note',noteId:note.id,text:note.text,at:LATER,marker});
    expect(only(after)).toEqual(note);
    expect(after.editNoteMarkerDetails?.[note.id]).toEqual(marker);
    expect(withoutEditNotes(after)).not.toHaveProperty('editNoteMarkerDetails');
    expect(run(after,{type:'remove-edit-note',noteId:note.id}).editNoteMarkerDetails).toBeUndefined();
    expect(()=>run(before,{type:'update-edit-note',noteId:note.id,text:note.text,at:LATER,marker:{durationFrames:-1}})).toThrow();
  });
  it('追加はメインの映像の使用箇所と素材の中の時刻を結び付け、版を 1 つ進める', () => {
    const next = add(base(), 45, '  ここを明るく  ');
    expect(next.revision).toBe(1);
    expect(next.editNotes).toEqual([{ id: `note-${Date.parse(AT).toString(36)}`, text: 'ここを明るく', createdAt: AT, updatedAt: AT, version: 1,
      status: 'open', frame: 45, resolution: 'exact', anchor: { clipOccurrenceId: 'video', sourceAssetId: 'source', sourceTime: r(3, 2) } }]);
  });
  it('メインの映像が無い時刻は結び付けず frame-only にする', () => {
    const doc = base(); doc.main = { videoTrackId: 'v2' };
    expect(only(add(doc, 45))).toMatchObject({ resolution: 'frame-only', frame: 45 });
    expect(only(add(doc, 45)).anchor).toBeUndefined();
  });
  it('同じ時刻に足しても内部の ID は重ならず、番号は時刻順に振り直す', () => {
    let doc = add(base(), 120, '後'); doc = add(doc, 30, '先'); doc = add(doc, 120, '後の 2 件目');
    expect(new Set(doc.editNotes!.map(note => note.id)).size).toBe(3);
    expect(numberedEditNotes(doc).map(item => [item.number, item.note.text])).toEqual([[1, '先'], [2, '後'], [3, '後の 2 件目']]);
  });
  it('書き直しは version を増やし、依頼中・対応済みの指示は open に戻す（依頼 ID は残す）。同じ本文なら何もしない', () => {
    const doc = requested(), id = only(doc).id;
    const next = run(doc, { type: 'update-edit-note', noteId: id, text: '書き直した', at: LATER });
    expect(only(next)).toMatchObject({ text: '書き直した', version: 2, status: 'open', aiRequestId: 'enr-1', updatedAt: LATER, createdAt: AT });
    expect(run(next, { type: 'update-edit-note', noteId: id, text: '書き直した', at: LATER })).toBe(next);
  });
  it('削除する。最後の 1 件を消すと editNotes の項目ごと無くなる', () => {
    const doc = add(base(), 45), next = run(doc, { type: 'remove-edit-note', noteId: only(doc).id });
    expect(next.editNotes).toBeUndefined();
    expect(next.revision).toBe(2);
  });
});

describe('状態の変更', () => {
  it('AI の「対応済み」は同じ依頼・同じ版・requested の時だけ通り、一言と実行を残す', () => {
    const doc = requested(), id = only(doc).id;
    const done = run(doc, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 1, summary: '明るさを上げました', runId: 'op-1' });
    expect(only(done)).toMatchObject({ status: 'ai-done', aiRequestId: 'enr-1', aiSummary: '明るさを上げました', aiRunId: 'op-1', updatedAt: AT });
    expect(() => run(doc, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-2', version: 1, summary: 'x' })).toThrow(STALE);
    expect(() => run(doc, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 2, summary: 'x' })).toThrow(STALE);
    expect(() => run(doc, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 1 })).toThrow(STALE);
  });
  it('人が「済」にした後や書き直した後は、AI は書けない', () => {
    const id = only(requested()).id;
    const done = run(requested(), { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 1, summary: '直した' });
    const confirmed = run(done, { type: 'set-edit-note-status', noteId: id, status: 'confirmed' });
    expect(only(confirmed).status).toBe('confirmed');
    expect(() => run(confirmed, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 1, summary: '上書き' })).toThrow(STALE);
    const rewritten = run(requested(), { type: 'update-edit-note', noteId: id, text: '別の指示', at: LATER });
    expect(() => run(rewritten, { type: 'set-edit-note-status', noteId: id, status: 'ai-done', requestId: 'enr-1', version: 1, summary: '直した' })).toThrow(STALE);
  });
  it('依頼中の指示は、依頼 ID を添えた取り消しか、AI の理由つきの返却でだけ open に戻る', () => {
    const doc = requested(), id = only(doc).id;
    expect(() => run(doc, { type: 'set-edit-note-status', noteId: id, status: 'open' })).toThrow('前の依頼を取り消す');
    expect(only(run(doc, { type: 'set-edit-note-status', noteId: id, status: 'open', requestId: 'enr-1' }))).toMatchObject({ status: 'open', aiRequestId: 'enr-1' });
    expect(only(run(doc, { type: 'set-edit-note-status', noteId: id, status: 'open', requestId: 'enr-1', version: 1, summary: '候補が 2 つあり特定できません' })))
      .toMatchObject({ status: 'open', aiSummary: '候補が 2 つあり特定できません' });
  });
  it('依頼にできるのは open で版が同じ指示だけ。人は「済」と「未対応に戻す」ができる', () => {
    const doc = add(base(), 45), id = only(doc).id;
    expect(() => run(doc, { type: 'set-edit-note-status', noteId: id, status: 'requested', requestId: 'enr-1', version: 2 })).toThrow('依頼の前に指示が変わりました');
    expect(() => run(requested(), { type: 'set-edit-note-status', noteId: id, status: 'requested', requestId: 'enr-2', version: 1 })).toThrow('依頼の前に指示が変わりました');
    const confirmed = run(doc, { type: 'set-edit-note-status', noteId: id, status: 'confirmed' });
    expect(only(run(confirmed, { type: 'set-edit-note-status', noteId: id, status: 'open' })).status).toBe('open');
    expect(() => run(requested(), { type: 'set-edit-note-status', noteId: id, status: 'confirmed' })).toThrow('依頼中の指示は「済」にできません');
  });
});

describe('文書の検証', () => {
  it('動画の外の位置・重なる ID・結び付けの欠け・知らない項目・依頼 ID の無い依頼中・件数の上限を断る', () => {
    const doc = add(base(), 45), note = only(doc);
    const broken = (patch: object) => ({ ...doc, editNotes: [{ ...note, ...patch }] });
    expect(() => validateSequenceDocument(broken({ frame: -1 }))).toThrow('編集指示の形が不正です');
    expect(() => validateSequenceDocument(broken({ anchor: undefined }))).toThrow('編集指示の形が不正です');
    expect(() => validateSequenceDocument(broken({ color: 'red' }))).toThrow('編集指示の形が不正です');
    expect(() => validateSequenceDocument(broken({ status: 'requested' }))).toThrow('編集指示の形が不正です');
    expect(() => validateSequenceDocument({ ...doc, editNotes: [note, note] })).toThrow('編集指示の ID が不正です');
    expect(() => run(base(), { type: 'add-edit-note', text: 'x', frame: 300, at: AT })).toThrow('動画の外');
    expect(() => run(base(), { type: 'add-edit-note', text: '   ', frame: 0, at: AT })).toThrow('本文');
    const many = { ...base(), editNotes: Array.from({ length: MAX_EDIT_NOTES }, (_, index) => ({ ...note, id: `note-${index}` })) };
    expect(() => run(many, { type: 'add-edit-note', text: 'x', frame: 0, at: AT })).toThrow(`${MAX_EDIT_NOTES} 件まで`);
  });
});

describe('元に戻す・描画', () => {
  it('指示の命令は Undo 1 回で戻り、やり直しで戻る', () => {
    const session = new SequenceSession('s', base());
    session.execute({ sessionId: 's', executionId: 'add', expectedRevision: 0, command: { type: 'add-edit-note', text: '一つ目', frame: 45, at: AT } });
    expect(session.document.editNotes).toHaveLength(1);
    session.execute({ sessionId: 's', executionId: 'undo', expectedRevision: 1, command: { type: 'undo' } });
    expect(session.document.editNotes).toBeUndefined();
    session.execute({ sessionId: 's', executionId: 'redo', expectedRevision: 2, command: { type: 'redo' } });
    expect(session.document.editNotes).toHaveLength(1);
  });
  it('描画の計画（書き出し・プレビュー・学習の入力）は editNotes を持たず、指示だけ違う 2 文書の描画の中身は同じ', () => {
    const plan = new ScenePlan(add(base(), 45));
    expect('editNotes' in plan.document).toBe(false);
    expect((plan.document as { editNotes?: unknown }).editNotes).toBeUndefined();
    const without = new ScenePlan(base());
    expect({ ...plan.document, revision: without.document.revision }).toEqual(without.document);
    expect(sequenceContentBytes(plan.document)).toBe(sequenceContentBytes(without.document));
    expect(withoutEditNotes(base())).toEqual(base());
  });
});

describe('動画の長さを変えた写しでも指示の位置で落ちない', () => {
  // 上限（sequenceEndFrame）は add-edit-note の命令で守る。文書の検査で見ると、長さを縮めた派生の写し（カットの途中検査・窓の切り出し）に指示が乗って落ちる。
  const late = () => add(base(), base().sequenceEndFrame - 1);
  it('後半に指示がある文書のカットが落ちず、指示が残る', () => {
    const next = run(late(), { type: 'ripple-delete', startFrame: 100, endFrame: 120 });
    expect(next.editNotes).toHaveLength(1);
    // 尺が縮んだ後の上限は検査ではなく付け替えの clamp が守る（終端を超えた指示を残さない）。
    expect(next.editNotes![0]!.frame).toBeLessThanOrEqual(lastNoteFrame(next));
  });
  it('後半に指示がある文書の窓の切り出しが落ちない', () => {
    expect(() => extractSequenceWindow(late(), 0, 10)).not.toThrow();
  });
  it('終端以上の frame でも検査は通り、負・小数・安全でない整数は落ちる', () => {
    const doc = add(base(), 45), note = only(doc);
    const withFrame = (frame: number) => ({ ...doc, editNotes: [{ ...note, frame }] });
    expect(() => validateSequenceDocument(withFrame(doc.sequenceEndFrame))).not.toThrow();
    expect(() => validateSequenceDocument(withFrame(doc.sequenceEndFrame + 1000))).not.toThrow();
    for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2]) expect(() => validateSequenceDocument(withFrame(bad))).toThrow('編集指示の形が不正です');
  });
});
