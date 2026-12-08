/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThumbnailReferences } from './ThumbnailReferences';
import type { ThumbnailReferences as References } from './useThumbnailReferences';

afterEach(cleanup);
const refs = (patch: Partial<References> = {}): References => ({
  summary: { orientation: 'landscape', folderName: '横型', count: 12, bytes: 34_500_000 }, busy: false, notice: null,
  add: vi.fn(async () => undefined), open: vi.fn(async () => undefined), refresh: vi.fn(async () => undefined), ...patch,
});

describe('欄の「参考画像」', () => {
  it('保存先の名前・枚数・容量を出し、「Finder で開く」で開く', () => {
    const value = refs();
    render(<ThumbnailReferences references={value} />);
    expect(screen.getByText('横型の保存先: 12 枚・34.5MB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finder で開く' }));
    expect(value.open).toHaveBeenCalled();
  });
  it('画像を選ぶと add に渡す。落とした画像も add に渡す', () => {
    const value = refs();
    render(<ThumbnailReferences references={value} />);
    const file = new File([new Uint8Array([0x89, 0x50])], '競合.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('参考画像を選ぶ'), { target: { files: [file] } });
    expect(value.add).toHaveBeenCalledWith([file]);
    fireEvent.drop(screen.getByRole('group', { name: '参考画像' }), { dataTransfer: { files: [file] } });
    expect(value.add).toHaveBeenCalledTimes(2);
  });
  it('0 枚の時は入れ方を案内し、結果や断りの文を出す。送っている間は選べない', () => {
    render(<ThumbnailReferences references={refs({ summary: { orientation: 'portrait', folderName: '縦型', count: 0, bytes: 0 }, notice: '画像（JPEG・PNG・WebP）だけ入れられます', busy: true })} />);
    expect(screen.getByText('縦型の保存先: 0 枚')).toBeTruthy();
    expect(screen.getByText(/競合のサムネの画面写真を、ここに落とすか選んでください/)).toBeTruthy();
    expect(screen.getByText('画像（JPEG・PNG・WebP）だけ入れられます')).toBeTruthy();
    expect((screen.getByLabelText('参考画像を選ぶ') as HTMLInputElement).disabled).toBe(true);
  });
});
