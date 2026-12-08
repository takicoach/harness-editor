/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ThumbnailAiLatest } from '../../../shared/thumbnailAi';
import { ThumbnailAiPanel } from './ThumbnailAiPanel';
import type { ThumbnailAi } from './useThumbnailAi';
import type { ThumbnailEditor } from './useThumbnailEditor';

afterEach(cleanup);
const editor = { document: { pages: [{ id: 'p1', name: '案A' }] }, page: { id: 'p1', name: '案A' }, pageId: 'p1', disabled: false } as unknown as ThumbnailEditor;
const latest = (cutout: ThumbnailAiLatest['cutout']): ThumbnailAiLatest => ({ request: null, status: null, label: null, message: null, cutout });
const ai = (value: ThumbnailAiLatest | null, deliverNow = vi.fn(async () => undefined)): ThumbnailAi => ({ latest: value, connected: true, busy: false, error: null, send: vi.fn(async () => true), deliverNow });
const panel = (value: ThumbnailAiLatest | null, deliverNow?: ReturnType<typeof vi.fn>) => <ThumbnailAiPanel editor={editor} ai={ai(value, deliverNow as never)} references={{ summary: null, busy: false, notice: null, add: vi.fn(), open: vi.fn(), refresh: vi.fn() }} open onOpenChange={() => undefined} onOpenAi={() => undefined} />;
const radio = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const MESSAGE = 'この Mac では切り抜けません（macOS 14 以降が必要です）';

describe('ThumbnailAiPanel の人物の切り抜き', () => {
  it('使えない環境では「あり」を選べず、理由を小さく出す。「AI に任せる」と「なし」は選べる', () => {
    render(panel(latest({ available: false, message: MESSAGE })));
    expect(radio('あり').disabled).toBe(true);
    expect(radio('AI に任せる').disabled).toBe(false);
    expect(radio('なし').disabled).toBe(false);
    expect(screen.getByText(`${MESSAGE}。「AI に任せる」では切り抜かずに作ります`)).toBeTruthy();
  });
  it('使える環境と、まだ分からない間は「あり」を選べ、理由は出ない', () => {
    const view = render(panel(latest({ available: true, message: null })));
    expect(radio('あり').disabled).toBe(false);
    view.rerender(panel(null));
    expect(radio('あり').disabled).toBe(false);
    expect(screen.queryByText(/この Mac では切り抜けません/)).toBeNull();
  });
  it('「あり」を選んだ後に使えないと分かったら「AI に任せる」に戻す', () => {
    const view = render(panel(latest({ available: true, message: null })));
    fireEvent.click(radio('あり'));
    expect(radio('あり').checked).toBe(true);
    view.rerender(panel(latest({ available: false, message: MESSAGE })));
    expect(radio('AI に任せる').checked).toBe(true);
  });
});

describe('ThumbnailAiPanel の状態の表示', () => {
  const state = (status: NonNullable<ThumbnailAiLatest['status']>, label: string): ThumbnailAiLatest => ({ ...latest(undefined), status, label });
  const NOTE = '（AI タブで質問していることがあります）';
  it('作業中と、競合を調べています（0 枚の案内・材料不足・型の選択で利用者の答えを待つ）には「AI タブで質問していることがあります」を添える', () => {
    const view = render(panel(state('working', '作業中')));
    expect(screen.getByRole('status').textContent).toBe(`作業中${NOTE}`);
    view.rerender(panel(state('researching', '競合を調べています')));
    expect(screen.getByRole('status').textContent).toBe(`競合を調べています${NOTE}`);
  });
  it('送信待ち・仕上がり確認中・完了・失敗には添えない', () => {
    const view = render(panel(state('pending', '送信待ち（AI タブで Enter）')));
    for (const [status, label] of [['pending', '送信待ち（AI タブで Enter）'], ['reviewing', '仕上がりを確認中'], ['done', '完了'], ['failed', '失敗']] as const) {
      view.rerender(panel(state(status, label)));
      expect(screen.getByRole('status').textContent).toBe(label);
    }
  });
});

describe('ThumbnailAiPanel の届ける前の依頼（設計 3.3）', () => {
  it('待っている理由を出し、前の依頼待ちの時だけ「今すぐ届ける」を出して押せる', () => {
    const deliverNow = vi.fn(async () => undefined);
    const waiting: ThumbnailAiLatest = { ...latest(undefined), status: 'pending', label: '待っています', message: '前の依頼が終わるのを待っています', canForce: true };
    const view = render(panel(waiting, deliverNow));
    expect(screen.getByRole('status').textContent).toBe('待っています: 前の依頼が終わるのを待っています');
    fireEvent.click(screen.getByRole('button', { name: '今すぐ届ける' }));
    expect(deliverNow).toHaveBeenCalledTimes(1);
    view.rerender(panel({ ...waiting, message: 'AI が確認を待っています。AI タブで答えてください', canForce: false }, deliverNow));
    expect(screen.queryByRole('button', { name: '今すぐ届ける' })).toBeNull();
  });
});
