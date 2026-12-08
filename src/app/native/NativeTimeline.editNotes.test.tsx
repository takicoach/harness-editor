// src/app/native/NativeTimeline.editNotes.test.tsx
/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { NativeTimeline } from './NativeTimeline';
import { applySequenceCommand } from '../../core/sequence/commands';
import { numberedEditNotes } from '../../core/sequence/editNotes';
import { numberedEditNotesWithDraft } from './editNotesView';
import type { EditNote, SequenceDocument } from '../../core/sequence/model';
import { rational as r } from '../../core/sequence/time';

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0); vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function fixture(): SequenceDocument { return { schemaVersion: 2, id: 'doc', name: 'fixture', revision: 0, fps: r(30), resolution: { width: 320, height: 180 }, sequenceEndFrame: 3000, background: '#000',
  assets: [], transcripts: [], transitions: [], ducking: { enabled: false, strength: 'mid' }, tracks: [{ id: 'v', kind: 'visual', name: '字幕', enabled: true }],
  clips: [{ id: 'c', trackId: 'v', name: '字幕A', startFrame: 300, durationFrames: 100, clock: { offset: r(0), rate: r(1), duration: r(100) }, content: { kind: 'telop', data: { text: 'A' } } }] }; }
/** 330〜350 をカットした文書（仕上げでは 20 コマのカットの帯が入る）。 */
const finished = () => applySequenceCommand(fixture(), { type: 'ripple-delete', startFrame: 330, endFrame: 350 });
const note = (id: string, frame: number, status: EditNote['status'] = 'open'): EditNote => ({ id, text: `指示 ${id}`, createdAt: '2026-10-16T01:02:03.000Z',
  updatedAt: '2026-10-16T01:02:03.000Z', version: 1, status, frame, resolution: 'frame-only' });
const notes = numberedEditNotes({ editNotes: [note('b', 335, 'ai-done'), note('a', 100)] });
type Props = ComponentProps<typeof NativeTimeline>;
function setup(extra: Partial<Props>) {
  const props: Props = { projectId: 'p', document: finished(), waveform: 'standard', frame: 0, selected: [], range: null, tool: 'select', zoom: 1, snap: false, ripple: false,
    onSelect: vi.fn(), onRange: vi.fn(), onSeek: vi.fn(), onDrop: vi.fn(), onCommand: vi.fn(async () => true), ...extra };
  return { ui: render(<NativeTimeline {...props} />), props };
}

it('仕上げでは、いちばん上の行に番号つきの指示点を出し、点と線の位置は仕上げの表示の換算を通す', () => {
  const onPick = vi.fn(), { ui, props } = setup({ mode: 'finish', editNotes: { notes, selectedId: 'b', onPick } });
  const points = [...ui.container.querySelectorAll<HTMLElement>('.native-edit-notes-lane [data-edit-note-id]')];
  expect(points.map(p => [p.textContent, p.dataset.frame, p.dataset.displayFrame, p.style.left, p.dataset.status]))
    .toEqual([['1', '100', '100', '232px', 'open'], ['2', '335', '355', '487px', 'ai-done']]);
  expect(points[1]!.getAttribute('aria-pressed')).toBe('true');
  expect([...ui.container.querySelectorAll<HTMLElement>('.native-edit-note-line')].map(line => [line.style.left, line.style.top]))
    .toEqual([['232px', '70px'], ['487px', '70px']]);
  fireEvent.click(points[0]!);
  expect(onPick).toHaveBeenCalledWith('a');
  expect(props.onSeek).not.toHaveBeenCalled();
});
it('編集・確認では指示の帯を出さない（仕上げだけを変える）', () => {
  for (const mode of ['edit', 'review']) {
    const { ui } = setup({ mode, editNotes: { notes, selectedId: null, onPick: vi.fn() } });
    expect(ui.container.querySelector('.native-edit-notes-lane')).toBeNull();
    cleanup();
  }
});

it('入力中は仮の点を番号つきで出し（位置は換算を通す）、後ろの点の番号が繰り下がる。押すと入力欄へ焦点を渡すだけ', () => {
  const doc = { editNotes: [note('a', 100), note('b', 335, 'ai-done')] };
  const view = numberedEditNotesWithDraft(doc, 340);
  const onFocusDraft = vi.fn(), onPick = vi.fn();
  const { ui, props } = setup({ mode: 'finish', editNotes: { notes: view.notes, draft: { ...view.draft!, onFocus: onFocusDraft }, selectedId: null, onPick } });
  const draft = ui.container.querySelector<HTMLElement>('.native-edit-notes-lane [data-edit-note-draft]')!;
  expect([draft.textContent, draft.dataset.frame, draft.dataset.displayFrame, draft.dataset.number, draft.style.left, draft.hasAttribute('data-edit-note-id')])
    .toEqual(['3', '340', '360', '3', '492px', false]);
  expect([...ui.container.querySelectorAll<HTMLElement>('.native-edit-notes-lane [data-edit-note-id]')].map(p => p.textContent)).toEqual(['1', '2']);
  expect([...ui.container.querySelectorAll<HTMLElement>('.native-edit-note-line')].map(line => line.style.left)).toEqual(['232px', '487px', '492px']);
  fireEvent.click(draft);
  expect(onFocusDraft).toHaveBeenCalled();
  expect(onPick).not.toHaveBeenCalled();
  expect(props.onSeek).not.toHaveBeenCalled();
});
it('入力中でなければ仮の点も線も出ない', () => {
  const { ui } = setup({ mode: 'finish', editNotes: { notes, selectedId: null, onPick: vi.fn() } });
  expect(ui.container.querySelector('[data-edit-note-draft]')).toBeNull();
});

it('左の「指示 ▶」で指示の一覧に切り替わり、トラックの行を隠す。吹き出しの位置は換算を通し、押すとその指示へ。もう一度押すと戻る', () => {
  const onPick = vi.fn(), { ui, props } = setup({ mode: 'finish', editNotes: { notes, selectedId: 'b', onPick } });
  const toggle = () => ui.container.querySelector<HTMLButtonElement>('.native-edit-notes-toggle')!;
  expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['指示 ▶', 'false']);
  expect(ui.container.querySelectorAll('.native-track').length).toBeGreaterThan(0);
  fireEvent.click(toggle());
  expect([toggle().textContent, toggle().getAttribute('aria-expanded')]).toEqual(['指示 ▼', 'true']);
  expect(ui.container.querySelector('.native-edit-notes-lane')).toBeNull();
  expect(ui.container.querySelectorAll('.native-track, .native-edit-note-line').length).toBe(0);
  expect(ui.container.querySelector('.native-ruler')).not.toBeNull();
  const pills = [...ui.container.querySelectorAll<HTMLElement>('.native-edit-notes-board [data-edit-note-id]')];
  expect(pills.map(p => [p.textContent, p.dataset.displayFrame, p.style.left, p.dataset.row, p.dataset.status, p.getAttribute('aria-pressed')]))
    .toEqual([['1指示 a', '100', '230px', '0', 'open', 'false'], ['2指示 b✓ AI 対応済み', '355', '485px', '0', 'ai-done', 'true']]);
  expect([...ui.container.querySelectorAll<HTMLElement>('.native-edit-notes-board-line')].map(line => line.style.left)).toEqual(['232px', '487px']);
  fireEvent.click(pills[0]!);
  expect(onPick).toHaveBeenCalledWith('a');
  expect(props.onSeek).not.toHaveBeenCalled();
  fireEvent.click(toggle());
  expect(ui.container.querySelector('.native-edit-notes-board')).toBeNull();
  expect(ui.container.querySelectorAll('.native-edit-notes-lane [data-edit-note-id]').length).toBe(2);
  expect(ui.container.querySelectorAll('.native-track').length).toBeGreaterThan(0);
});
it('一覧では、重なる吹き出しを下の段へずらし、段が増えたら高さも伸ばす', () => {
  const crowded = numberedEditNotes({ editNotes: [100, 101, 102, 103, 104].map(frame => note(`n${frame}`, frame)) });
  const { ui } = setup({ mode: 'finish', editNotes: { notes: crowded, selectedId: null, onPick: vi.fn() } });
  fireEvent.click(ui.container.querySelector('.native-edit-notes-toggle')!);
  expect([...ui.container.querySelectorAll<HTMLElement>('.native-edit-notes-board [data-edit-note-id]')].map(p => [p.textContent, p.dataset.row, p.style.top]))
    .toEqual([['1指示 n100', '0', '10px'], ['2指示 n101', '1', '46px'], ['3指示 n102', '2', '82px'], ['4指示 n103', '3', '118px'], ['5指示 n104', '4', '154px']]);
  expect(ui.container.querySelector<HTMLElement>('.native-edit-notes-board')!.style.height).toBe('200px');
});
it('一覧でも書きかけは点線の吹き出しで、打っている文をそのまま出す（空なら「入力中…」）。押すと入力欄へ焦点を渡すだけ', () => {
  const view = numberedEditNotesWithDraft({ editNotes: [note('a', 100)] }, 340), onFocus = vi.fn(), onPick = vi.fn();
  const { ui } = setup({ mode: 'finish', editNotes: { notes: view.notes, draft: { ...view.draft!, text: 'BGM を少し下げて', onFocus }, selectedId: null, onPick } });
  fireEvent.click(ui.container.querySelector('.native-edit-notes-toggle')!);
  const draft = ui.container.querySelector<HTMLElement>('.native-edit-notes-board [data-edit-note-draft]')!;
  expect([draft.textContent, draft.dataset.number, draft.dataset.displayFrame, draft.style.left]).toEqual(['2BGM を少し下げて', '2', '360', '490px']);
  expect(ui.container.querySelector('.native-edit-notes-board-line[data-edit-note-draft-line]')).not.toBeNull();
  fireEvent.click(draft);
  expect(onFocus).toHaveBeenCalled();
  expect(onPick).not.toHaveBeenCalled();
  cleanup();
  const empty = setup({ mode: 'finish', editNotes: { notes: view.notes, draft: { ...view.draft!, onFocus }, selectedId: null, onPick } }).ui;
  fireEvent.click(empty.container.querySelector('.native-edit-notes-toggle')!);
  expect(empty.container.querySelector('.native-edit-notes-board [data-edit-note-draft]')!.textContent).toBe('2入力中…');
});
it('指示が無い時の一覧は、足し方を一言出す', () => {
  const { ui } = setup({ mode: 'finish', editNotes: { notes: [], selectedId: null, onPick: vi.fn() } });
  fireEvent.click(ui.container.querySelector('.native-edit-notes-toggle')!);
  expect(ui.container.querySelector('.native-edit-notes-board-empty')!.textContent).toContain('N キー');
});
