/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture } from '../../../core/sequence/fixtures';
import type { EditNote, SequenceDocument } from '../../../core/sequence/model';
import { NativeMarkersPanel } from './NativeMarkersPanel';

afterEach(cleanup);
const note = (id: string, frame: number, text: string): EditNote => ({ id, text, frame, createdAt: '2026-11-21T00:00:00.000Z', updatedAt: '2026-11-21T00:00:00.000Z', version: 1, status: 'open', resolution: 'frame-only' });
const doc = (notes: EditNote[]): SequenceDocument => ({ ...fixture(), editNotes: notes });
const setup = (notes: EditNote[], over: Partial<Parameters<typeof NativeMarkersPanel>[0]> = {}) => {
  const props = { document: doc(notes), frame: 60, blocked: false, onSeek: vi.fn(), onAdd: vi.fn(async () => true), onRename: vi.fn(async () => true), onRemove: vi.fn(async () => true), ...over };
  return { props, view: render(<NativeMarkersPanel {...props} />) };
};

describe('NativeMarkersPanel', () => {
  it('再生位置だけでは検索を再計算せず、コメント・色・目印の更新は反映する', () => {
    const notes = [note('blue', 60, '後半'), note('old', 90, '確認')];
    const document: SequenceDocument = {
      ...doc(notes), editNoteMarkerDetails: { blue: { color: 'sky', comment: '確認' } },
    };
    const { props, view } = setup(notes, { document });
    const search = view.getByRole('searchbox', { name: 'マーカーを検索' });
    const color = view.getByRole('combobox', { name: 'マーカーの色' });
    fireEvent.change(search, { target: { value: '確認' } });
    fireEvent.change(color, { target: { value: 'sky' } });
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      view.rerender(<NativeMarkersPanel {...props} frame={61} />);
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
    expect(view.getByTitle('後半').closest('li')?.hasAttribute('data-current')).toBe(false);
    const changed = { ...document, editNoteMarkerDetails: { blue: { color: 'amber' as const, comment: '保留' } } };
    view.rerender(<NativeMarkersPanel {...props} document={changed} frame={61} />);
    expect(view.queryByTitle('後半')).toBeNull();
    fireEvent.change(color, { target: { value: 'amber' } });
    expect(view.queryByTitle('後半')).toBeNull();
    fireEvent.change(search, { target: { value: '保留' } });
    expect(view.getByTitle('後半')).toBeTruthy();
    view.rerender(<NativeMarkersPanel {...props} document={{ ...changed, editNotes: [notes[1]!] }} frame={61} />);
    expect(view.queryByTitle('後半')).toBeNull();
  });

  it('名前・コメントの検索と色を組み合わせ、既定色の旧マーカーにも移動できる', () => {
    const notes = [note('old', 5, '旧い目印'), note('blue', 60, '後半'), note('warm', 90, '後半の案')];
    const { props, view } = setup(notes, { document: {
      ...doc(notes), editNoteMarkerDetails: { blue: { color: 'sky', comment: 'ＣＵＴ候補' }, warm: { color: 'amber' } },
    } });
    const search = view.getByRole('searchbox', { name: 'マーカーを検索' });
    const color = view.getByRole('combobox', { name: 'マーカーの色' });
    fireEvent.change(search, { target: { value: ' cut ' } });
    expect(view.queryByTitle('旧い目印')).toBeNull();
    expect(view.queryByTitle('後半の案')).toBeNull();
    expect(view.getByTitle('後半')).toBeTruthy();
    fireEvent.change(color, { target: { value: 'amber' } });
    expect(view.getByText('条件に合うマーカーがありません。')).toBeTruthy();
    fireEvent.change(search, { target: { value: '後半' } });
    expect(view.queryByTitle('後半')).toBeNull();
    expect(view.getByTitle('後半の案')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(color, { target: { value: 'default' } });
    expect(view.queryByTitle('後半の案')).toBeNull();
    fireEvent.click(view.getByTitle('旧い目印'));
    expect(props.onSeek).toHaveBeenCalledWith(5);
  });

  it('lists markers in time order with timecodes and jumps on click', () => {
    const { props, view } = setup([note('b', 90, '後'), note('a', 30, '前')]);
    const items = within(view.getByRole('list', { name: 'マーカー一覧' })).getAllByRole('listitem');
    expect(items.map(item => item.querySelector('.native-marker-name')?.textContent)).toEqual(['前', '後']);
    expect(items[0]!.querySelector('.native-marker-time')?.textContent).toBe('00:00:01:00');
    fireEvent.click(within(items[1]!).getByTitle('後'));
    expect(props.onSeek).toHaveBeenCalledWith(90);
  });
  it('shows an empty message', () => {
    expect(setup([]).view.getByText('マーカーはまだありません。')).toBeTruthy();
  });
  it('adds at the playhead with the typed name, or a default name', async () => {
    const { props, view } = setup([]);
    fireEvent.click(view.getByRole('button', { name: '再生位置に追加' }));
    await waitFor(() => expect(props.onAdd).toHaveBeenCalledWith('マーカー', 60));
    fireEvent.change(view.getByLabelText('新しいマーカーの名前'), { target: { value: '  乾杯  ' } });
    fireEvent.click(view.getByRole('button', { name: '再生位置に追加' }));
    await waitFor(() => expect(props.onAdd).toHaveBeenLastCalledWith('乾杯', 60));
  });
  it('再生中は押した時の今の位置（readFrame）に追加する。表示の位置（1 秒に数回）は使わず、今の位置が末尾より後なら追加しない', async () => {
    let live = 75;
    const { props, view } = setup([], { readFrame: () => live });
    fireEvent.click(view.getByRole('button', { name: '再生位置に追加' }));
    await waitFor(() => expect(props.onAdd).toHaveBeenCalledWith('マーカー', 75));
    live = 300;
    fireEvent.click(view.getByRole('button', { name: '再生位置に追加' }));
    await waitFor(() => expect(view.getByRole('button', { name: '再生位置に追加' })).toHaveProperty('disabled', false));
    expect(props.onAdd).toHaveBeenCalledTimes(1);
  });
  it('cannot add beyond the end of the sequence or while blocked', () => {
    expect((setup([], { frame: 300 }).view.getByRole('button', { name: '再生位置に追加' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const blocked = setup([note('a', 1, 'x')], { blocked: true }).view;
    expect((blocked.getByRole('button', { name: '再生位置に追加' }) as HTMLButtonElement).disabled).toBe(true);
    expect((blocked.getByRole('button', { name: 'xを削除' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('renames and removes', async () => {
    const { props, view } = setup([note('a', 30, '前')]);
    fireEvent.click(view.getByRole('button', { name: '前の名前を書き直す' }));
    fireEvent.change(view.getByLabelText('前の新しい名前'), { target: { value: '新' } });
    fireEvent.click(view.getByRole('button', { name: '更新' }));
    await waitFor(() => expect(props.onRename).toHaveBeenCalledWith('a', '新'));
    await waitFor(() => expect(view.queryByLabelText('前の新しい名前')).toBeNull());
    fireEvent.click(view.getByRole('button', { name: '前を削除' }));
    await waitFor(() => expect(props.onRemove).toHaveBeenCalledWith('a'));
  });
  it('keeps the edit open when the update fails', async () => {
    const { view } = setup([note('a', 30, '前')], { onRename: vi.fn(async () => false) });
    fireEvent.click(view.getByRole('button', { name: '前の名前を書き直す' }));
    fireEvent.change(view.getByLabelText('前の新しい名前'), { target: { value: '新' } });
    fireEvent.click(view.getByRole('button', { name: '更新' }));
    await waitFor(() => expect((view.getByLabelText('前の新しい名前') as HTMLInputElement).value).toBe('新'));
  });
  it('marks the marker under the playhead', () => {
    const { view } = setup([note('a', 60, '今'), note('b', 90, '先')]);
    expect(view.getByTitle('今').closest('li')!.getAttribute('data-current')).toBe('true');
    expect(view.getByTitle('先').closest('li')!.getAttribute('data-current')).toBeNull();
  });
  it('drops a half-written rename when that note is changed or removed from outside', () => {
    const { props, view } = setup([note('a', 30, '前'), note('b', 60, '後')]);
    fireEvent.click(view.getByRole('button', { name: '前の名前を書き直す' }));
    fireEvent.change(view.getByLabelText('前の新しい名前'), { target: { value: '書きかけ' } });
    view.rerender(<NativeMarkersPanel {...props} document={doc([note('a', 30, '前'), { ...note('b', 60, '後'), text: '他の変更' }])} />);
    expect((view.getByLabelText('前の新しい名前') as HTMLInputElement).value).toBe('書きかけ');
    view.rerender(<NativeMarkersPanel {...props} document={doc([{ ...note('a', 30, '前'), version: 2, text: '外で変更' }, note('b', 60, '後')])} />);
    expect(view.queryByLabelText('前の新しい名前')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '外で変更の名前を書き直す' }));
    fireEvent.change(view.getByLabelText('外で変更の新しい名前'), { target: { value: 'x' } });
    view.rerender(<NativeMarkersPanel {...props} document={doc([note('b', 60, '後')])} />);
    expect(view.queryByLabelText('外で変更の新しい名前')).toBeNull();
  });
});
