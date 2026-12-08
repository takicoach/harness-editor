import type { ReactNode } from 'react';
import { parseTimecode } from '../../shared/timecode';

/** 入力した時間 → コマ。数字だけ（例 10000）は右詰めの時分秒コマ。それ以外は既存の書式（時:分:秒:コマ・分:秒・秒・1800f）。 */
export function parseEntry(text: string, fps: number, dropFrame = false): number | null {
  const value = text.normalize('NFKC').trim(); // 全角の数字・コロン（IME オンのまま打った値）を半角へ
  if (/^\d{1,8}$/.test(value)) {
    const p = value.padStart(8, '0');
    return parseTimecode(`${p.slice(0, 2)}:${p.slice(2, 4)}:${p.slice(4, 6)}:${p.slice(6, 8)}`, fps, dropFrame);
  }
  return parseTimecode(value, fps, dropFrame);
}

export interface NativeTimecodeEntryHandle { open(): void }
export interface NativeTimecodeEntryProps {
  frame: number; fps: number; endFrame: number; dropFrame?: boolean; ariaShortcut?: string; onSeek(frame: number): void; children: ReactNode;
}
