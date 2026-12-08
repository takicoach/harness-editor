import { describe, expect, it } from 'vitest';
import { fixture } from '../../../core/sequence/fixtures';
import { clipInfoRows, sequenceInfoRows } from './infoRows';

const doc = fixture();
const rows = (ids: string[]) => clipInfoRows(doc, ids);
const value = (list: ReturnType<typeof rows>, label: string) => list.find(row => row.label === label)?.value;

describe('sequenceInfoRows', () => {
  it('shows size, rate, frame count and the playhead', () => {
    const list = sequenceInfoRows(doc, 45);
    expect(list).toEqual([
      { label: '再生位置', value: '00:00:01:15' },
      { label: 'シーケンスの大きさ', value: '1920 × 1080' },
      { label: 'フレームレート', value: '30 fps' },
      { label: 'コマ数', value: '300 コマ' },
      { label: '長さ', value: '00:00:10:00' },
    ]);
  });
});
describe('clipInfoRows', () => {
  it('returns nothing when no clip is selected', () => { expect(rows([])).toEqual([]); });
  it('describes one video clip: name, kind, track, times, source position', () => {
    const list = rows(['video']);
    expect(value(list, '名前')).toBe('映像');
    expect(value(list, '種類')).toBe('映像');
    expect(value(list, 'トラック')).toBe('映像1');
    expect(value(list, '開始')).toBe('00:00:00:00');
    expect(value(list, '終了')).toBe('00:00:10:00');
    expect(value(list, '長さ')).toBe('00:00:10:00');
    expect(value(list, '素材')).toBe('映像');
    expect(value(list, '素材の中の位置')).toBe('00:00:00:00 〜 00:00:10:00');
  });
  it('names audio roles and leaves out source position for text clips', () => {
    expect(value(rows(['audio']), '種類')).toBe('音声（話し声）');
    expect(value(rows(['music']), '種類')).toBe('音声（BGM）');
    const telop = rows(['telop']);
    expect(value(telop, '種類')).toBe('テロップ');
    expect(value(telop, '開始')).toBe('00:00:01:00');
    expect(telop.some(row => row.label === '素材の中の位置')).toBe(false);
  });
  it('summarises a multi-selection by count and span, ignoring ids that no longer exist', () => {
    const list = rows(['video', 'telop', 'gone']);
    expect(list).toEqual([
      { label: '選択', value: '2 個のクリップ' },
      { label: '開始', value: '00:00:00:00' },
      { label: '終了', value: '00:00:10:00' },
      { label: '長さ', value: '00:00:10:00' },
    ]);
    expect(rows(['gone'])).toEqual([]);
  });
});
