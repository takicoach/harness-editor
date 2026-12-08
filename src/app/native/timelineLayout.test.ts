import { describe, expect, it } from 'vitest';
import { AUDIO_METER_WIDTH, MIN_TIME_AREA_WIDTH, audioMeterShown, chromeFor, timelineLayout, timelineMetrics, trackNumbers } from './timelineLayout';

const kinds = ['visual', 'visual', 'audio', 'audio'] as const;
const rows = (heights: number[]) => heights.map((height, index) => ({ kind: kinds[index]!, height }));

describe('寸法（設計 §3・§13-2）', () => {
  it('Harness は今の値（見出し 132・目盛り 36・補助の行 34・区切りは段に含む・帯なし）', () => {
    expect(timelineMetrics('harness')).toEqual({ chrome: 'harness', labelWidth: 132, rulerHeight: 36, cutLaneHeight: 34, showsCutLane: true, rowSeparator: 0, kindGap: 0, nameMinHeight: 0 });
  });
  it('追加の編集配置系は見出し 204・目盛り 30・区切り 1・帯 5。track-only だけ補助の行を出さず、名前は段 60 以上', () => {
    expect(timelineMetrics('track')).toEqual({ chrome: 'track', labelWidth: 204, rulerHeight: 30, cutLaneHeight: 34, showsCutLane: true, rowSeparator: 1, kindGap: 5, nameMinHeight: 0 });
    expect(timelineMetrics('track-only')).toEqual({ chrome: 'track-only', labelWidth: 204, rulerHeight: 30, cutLaneHeight: 34, showsCutLane: false, rowSeparator: 1, kindGap: 5, nameMinHeight: 60 });
  });
});

describe('縦の並び', () => {
  it('Harness: 上端は目盛り＋補助の行から段の高さを積む（今の NativeTimeline と同じ）', () => {
    const layout = timelineLayout({ chrome: 'harness', cutsLane: true, extraTop: 0, rows: rows([46, 28, 58, 58]) });
    expect(layout.tracksTop).toBe(70);
    expect(layout.rows.map(row => row.top)).toEqual([70, 116, 144, 202]);
    expect(layout.rows.map(row => row.outer)).toEqual([46, 28, 58, 58]);
    expect(layout.kindGapTop).toBeNull();
    expect(layout.bottom).toBe(260);
  });
  it('Harness: 補助の行が無い時と、上に足す行（extraTop）がある時', () => {
    const layout = timelineLayout({ chrome: 'harness', cutsLane: false, extraTop: 50, rows: rows([46, 46, 58, 58]) });
    expect(layout.cutsLane).toBe(false);
    expect(layout.rows[0]!.top).toBe(86);
  });
  it('追加の編集配置: 段の外寸は 41、映像の後・音声の前に 5 の帯を 1 回だけ挟む', () => {
    const layout = timelineLayout({ chrome: 'track', cutsLane: true, extraTop: 0, rows: rows([40, 40, 40, 40]) });
    expect(layout.rows.map(row => row.top)).toEqual([64, 105, 151, 192]);
    expect(layout.rows.map(row => row.outer)).toEqual([41, 41, 41, 41]);
    expect(layout.kindGapTop).toBe(146);
    expect(layout.bottom).toBe(233);
  });
  it('track-only: 補助の行を頼まれても出さない', () => {
    const layout = timelineLayout({ chrome: 'track-only', cutsLane: true, extraTop: 0, rows: rows([40, 40, 40, 40]) });
    expect(layout.cutsLane).toBe(false);
    expect(layout.rows.map(row => row.top)).toEqual([30, 71, 117, 158]);
    expect(layout.kindGapTop).toBe(112);
    expect(layout.bottom).toBe(199);
  });
  it('音声の段が先頭なら帯を挟まない', () => {
    expect(timelineLayout({ chrome: 'track', cutsLane: false, extraTop: 0, rows: [{ kind: 'audio', height: 40 }] }).kindGapTop).toBeNull();
  });
});

describe('見た目の種類と番号', () => {
  it('追加の編集配置の編集タブだけ追加の編集配置系', () => {
    expect(chromeFor(false, 'track')).toBe('harness');
    expect(chromeFor(false, 'track-only')).toBe('harness');
    expect(chromeFor(true, 'track')).toBe('track');
    expect(chromeFor(true, 'track-only')).toBe('track-only');
  });
  it('番号は文書の順に映像 V1…・音声 A1…（画面では映像が逆順なので下から V1）', () => {
    expect([...trackNumbers([{ id: 'v1', kind: 'visual' }, { id: 'a1', kind: 'audio' }, { id: 'v2', kind: 'visual' }, { id: 'a2', kind: 'audio' }])])
      .toEqual([['v1', 'V1'], ['a1', 'A1'], ['v2', 'V2'], ['a2', 'A2']]);
  });
});

describe('音声メーター（設計 §3・§13-3）', () => {
  it('枠の幅 110、時間の領域の下限 360', () => {
    expect(AUDIO_METER_WIDTH).toBe(110);
    expect(MIN_TIME_AREA_WIDTH).toBe(360);
  });
  it('追加の編集配置系は、欄の幅 − 見出し 204 − メーター 110 が 360 以上の時だけ出す（674 で出し、673 で畳む）', () => {
    for (const chrome of ['track', 'track-only'] as const) {
      expect(audioMeterShown(chrome, 674)).toBe(true);
      expect(audioMeterShown(chrome, 673)).toBe(false);
    }
  });
  it('track と track-only は見出しの幅が同じなので、どの幅でも判定が同じ（NativeWorkspace が track で判定してよい根拠）', () => {
    expect(timelineMetrics('track').labelWidth).toBe(timelineMetrics('track-only').labelWidth);
  });
  it('Harness の見た目（Harness の配置・仕上げタブ）では幅に関係なく出さない', () => {
    expect(audioMeterShown('harness', 4000)).toBe(false);
  });
});
