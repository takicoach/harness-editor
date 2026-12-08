/** @vitest-environment jsdom */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../core/sequence/fixtures';
import { NativeEditNotesPanel, type NativeEditNotesPanelProps } from './NativeEditNotesPanel';

// 声のボタンは偽物にする（録音の始まりと、文字が返る時を試験から押す）。
let unmounts = 0;
vi.mock('../panels/VoiceNoteButton', () => ({
  VoiceNoteButton: (props: { onStart?: () => void; onText: (text: string) => void }) => <>
    <Spy />
    <button type="button" onClick={() => props.onStart?.()}>声で入力</button>
    <button type="button" onClick={() => props.onText('声の文')}>文字が返る</button>
  </>,
}));
function Spy() { useEffect(() => () => { unmounts += 1; }, []); return null; }
afterEach(() => { cleanup(); unmounts = 0; });
function setup(extra: Partial<NativeEditNotesPanelProps> = {}) {
  const props: NativeEditNotesPanelProps = { projectId: 'p1', document: fixture(), insert: { ok: true, frame: 45 }, draft: null,
    onOpenDraft: vi.fn(async () => ({ key: 7, frame: 45 })), onCloseDraft: vi.fn(), selectedId: null, onPick: vi.fn(),
    onAdd: vi.fn(async () => true), onUpdate: vi.fn(async () => true), onRemove: vi.fn(async () => true), onStatus: vi.fn(async () => true),
    request: null, onRequest: vi.fn(), onCancelRequest: vi.fn(), busy: false, voiceEnabled: true, onVoiceError: vi.fn(), ...extra };
  const view = render(<NativeEditNotesPanel {...props} />);
  return { props, view, rerender: (next: Partial<NativeEditNotesPanelProps>) => view.rerender(<NativeEditNotesPanel {...props} {...next} />) };
}
const value = (view: ReturnType<typeof render>, name: string) => (view.getByRole('textbox', { name }) as HTMLInputElement).value;

it('設定がオフなら声のボタンを出さない', () => {
  expect(setup({ voiceEnabled: false }).view.queryByRole('button', { name: '声で入力' })).toBeNull();
});
it('入力欄が無い時に録音を始めると、その時の位置で入力欄を開き、返った文をその欄に入れる', async () => {
  const { view, props, rerender } = setup();
  await act(async () => { fireEvent.click(view.getByRole('button', { name: '声で入力' })); });
  expect(props.onOpenDraft).toHaveBeenCalledTimes(1);
  rerender({ draft: { key: 7, frame: 45 } });
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  expect(value(view, '指示（0:01）')).toBe('声の文');
});
it('入力欄が開いている時は開き直さず、その欄に入れる', () => {
  const { view, props } = setup({ draft: { key: 7, frame: 45 } });
  fireEvent.click(view.getByRole('button', { name: '声で入力' }));
  expect(props.onOpenDraft).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  expect(value(view, '指示（0:01）')).toBe('声の文');
});
it('入力先が決まる前（入力欄を開く途中）に文字が返った時は捨てる', async () => {
  let release!: (draft: { key: number; frame: number }) => void;
  const { view, rerender } = setup({ onOpenDraft: vi.fn(() => new Promise<{ key: number; frame: number }>(resolve => { release = resolve; })) });
  fireEvent.click(view.getByRole('button', { name: '声で入力' }));
  rerender({ draft: { key: 7, frame: 45 } }); // 入力欄は先に出ている（effect の空にしが働かない形）
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  await act(async () => { release({ key: 7, frame: 45 }); });
  expect(value(view, '指示（0:01）')).toBe('');
});
it('入力欄を開けなかった時は録音を捨てて理由を出す', async () => {
  const { view, props } = setup({ onOpenDraft: vi.fn(async () => null) });
  await act(async () => { fireEvent.click(view.getByRole('button', { name: '声で入力' })); });
  expect(props.onVoiceError).toHaveBeenCalledWith('入力欄を開けなかったので、声の文は入れません');
  expect(unmounts).toBe(1); // 声のボタンを作り直した＝録音は破棄された
});
it('指示タブが隠れたら声のボタンを外す（録音は捨てられる）', () => {
  const { view, rerender } = setup();
  rerender({ active: false });
  expect(view.queryByRole('button', { name: '声で入力' })).toBeNull();
  expect(unmounts).toBe(1);
});
it('文字が返る前に入力欄を取りやめて開き直した（入力先が変わった）時は捨てる', () => {
  const { view, rerender } = setup({ draft: { key: 7, frame: 45 } });
  fireEvent.click(view.getByRole('button', { name: '声で入力' }));
  rerender({ draft: { key: 8, frame: 90 } });
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  expect(value(view, '指示（0:03）')).toBe('');
});
it('文字が返る前に取りやめた（入力欄を閉じた）時は捨てる', () => {
  const { view, rerender } = setup({ draft: { key: 7, frame: 45 } });
  fireEvent.click(view.getByRole('button', { name: '声で入力' }));
  rerender({ draft: null });
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  rerender({ draft: { key: 7, frame: 45 } }); // 同じ key の欄は空にし直されないので、入っていれば見える
  expect(value(view, '指示（0:01）')).toBe('');
});
it('文字が返る前に案件を変えた時は捨てる', () => {
  const { view, rerender } = setup({ draft: { key: 7, frame: 45 } });
  fireEvent.click(view.getByRole('button', { name: '声で入力' }));
  rerender({ projectId: 'p2' });
  fireEvent.click(view.getByRole('button', { name: '文字が返る' }));
  expect(value(view, '指示（0:01）')).toBe('');
});
