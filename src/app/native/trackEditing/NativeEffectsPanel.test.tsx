/** @vitest-environment jsdom */
import {cleanup, fireEvent, render, waitFor, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {NativeCommand} from '../api';
import {fixture} from '../../../core/sequence/fixtures';
import {draggedEffect,EFFECT_ENTRIES} from './effectCatalog';
import {NativeEffectsPanel} from './NativeEffectsPanel';
import {NO_LOCKS} from './trackLock';
import {twoClipDocument} from '../__fixtures__/transitionFixture';

afterEach(cleanup);
const setup = (over: Partial<Parameters<typeof NativeEffectsPanel>[0]> = {}) => {
  const props = {document: fixture(), selected: ['video'] as string[], locks: NO_LOCKS, blocked: false, onApply: vi.fn(async (_command: NativeCommand) => true), ...over};
  return {props, view: render(<NativeEffectsPanel {...props} />)};
};
const row = (view: ReturnType<typeof render>, name: string) => view.getByRole('button', {name});

describe('NativeEffectsPanel', () => {
  it('並べた効果を分類ごとに全部出す', () => {
    const {view} = setup();
    for (const category of ['映像の効果', '切り替え', '文字の動き', '音の効果']) expect(view.getByText(category)).toBeTruthy();
    expect(view.getAllByRole('button').filter(b => b.classList.contains('native-pp-row-button'))).toHaveLength(EFFECT_ENTRIES.length);
  });
  it('検索で絞り込み、一致が無ければ案内する', () => {
    const {view} = setup();
    fireEvent.change(view.getByLabelText('エフェクトを検索'), {target: {value: 'ぼかし'}});
    expect(row(view, 'ぼかし')).toBeTruthy();
    expect(view.queryByRole('button', {name: '左右反転'})).toBeNull();
    fireEvent.change(view.getByLabelText('エフェクトを検索'), {target: {value: 'zzzz'}});
    expect(view.getByText('一致するエフェクトがありません。')).toBeTruthy();
  });
  it('ダブルクリックで選択中のクリップへ適用する', async () => {
    const {props, view} = setup();
    fireEvent.doubleClick(row(view, '明るさ'));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(props.onApply).mock.calls[0]![0]).toMatchObject({type: 'update-clip', clipId: 'video'});
  });
  it('「適用」ボタンは選んだ行を適用する。行を選ぶまで押せない', async () => {
    const {props, view} = setup();
    const button = view.getByRole('button', {name: '適用'}) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(row(view, 'コントラスト'));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
  });
  it('クリップが無ければ適用できず、理由を出す', () => {
    const {props, view} = setup({selected: []});
    fireEvent.click(row(view, '明るさ'));
    fireEvent.doubleClick(row(view, '明るさ'));
    expect((view.getByRole('button', {name: '適用'}) as HTMLButtonElement).disabled).toBe(true);
    expect(within(view.getByRole('status')).getByText(/クリップを選ぶと適用できます/)).toBeTruthy();
    expect(props.onApply).not.toHaveBeenCalled();
  });
  it('付けられない組み合わせは無効にして理由を出す（音の効果を映像へ）', () => {
    const {props, view} = setup();
    const fade = row(view, '音のフェードイン');
    expect(fade.getAttribute('aria-disabled')).toBe('true');
    fireEvent.doubleClick(fade);
    expect(view.getByRole('status').textContent).toContain('音のクリップ');
    expect((view.getByRole('button', {name: '適用'}) as HTMLButtonElement).disabled).toBe(true);
    expect(props.onApply).not.toHaveBeenCalled();
  });
  it('explains how to apply a picture effect when linked video and audio are selected', () => {
    const document=fixture(), video=document.clips.find(clip=>clip.id==='video')!, audio=document.clips.find(clip=>clip.id==='audio')!;
    video.linkGroupId=audio.linkGroupId='linked-pair';
    const {view,props}=setup({document,selected:['video','audio']});
    const brightness=row(view,'明るさ');
    expect(brightness.getAttribute('title')).toContain('映像と音声をまとめて選ぶ');
    fireEvent.click(brightness);
    expect(view.getByRole('status').textContent).toContain('映像と音声をまとめて選ぶ');
    expect(props.onApply).not.toHaveBeenCalled();
  });
  it('他の編集と同じ守り（blocked）の間は何も送らない', () => {
    const {props, view} = setup({blocked: true});
    fireEvent.doubleClick(row(view, '明るさ'));
    expect((view.getByRole('button', {name: '適用'}) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByRole('status').textContent).toContain('いまは編集できません');
    expect(props.onApply).not.toHaveBeenCalled();
  });
  it('切り替えは選んだクリップの終わりのつなぎ目へ', async () => {
    const {props, view} = setup({document: twoClipDocument(), selected: ['c1']});
    fireEvent.doubleClick(row(view, 'クロスフェード'));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(props.onApply).mock.calls[0]![0]).toMatchObject({type: 'set-transition'});
  });
  it('適用中は二重に送らない', async () => {
    let release = () => {};
    const onApply = vi.fn((_command: NativeCommand) => new Promise<boolean>(resolve => { release = () => resolve(true); }));
    const {view} = setup({onApply});
    fireEvent.doubleClick(row(view, '明るさ'));
    fireEvent.doubleClick(row(view, '明るさ'));
    expect(onApply).toHaveBeenCalledTimes(1);
    release();
  });
});

it('starts a drag even when the current selection cannot take the effect',()=>{
  const {view}=setup({selected:['audio']});
  const dataTransfer={setData:vi.fn(),effectAllowed:'none'};
  fireEvent.dragStart(row(view,'左右反転'),{dataTransfer});
  expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-harness-effect-flip-x','flip-x');
  expect(dataTransfer.effectAllowed).toBe('copy');
});

it('matches the browser lower-case drag type to effects with mixed-case IDs',()=>{
  const effect=EFFECT_ENTRIES.find(entry=>entry.id==='transition-fadeBlack');
  expect(effect).toBeDefined();
  expect(draggedEffect(['application/x-harness-effect-transition-fadeblack'])).toBe(effect);
});
