import { expect, it } from 'vitest';
import { TRACK_TRACK_HEIGHT, TRACK_TRACK_HEIGHT_MAX, trackTrackHeight } from './trackHeight';

it('追加の編集配置系の段の基準: 既定 46 で 40、最大 72 で 64（設計 §13-4）', () => {
  expect(TRACK_TRACK_HEIGHT).toBe(40);
  expect(TRACK_TRACK_HEIGHT_MAX).toBe(64);
  expect(trackTrackHeight(46)).toBe(40);
  expect(trackTrackHeight(72)).toBe(64);
});
it('46 以下は 40×設定/46（下限 28）、46 を超えたら 40→64 の直線。範囲の外は 28〜72 に寄せる', () => {
  expect(trackTrackHeight(28)).toBe(28);
  expect(trackTrackHeight(35)).toBe(30);
  expect(trackTrackHeight(47)).toBe(41);
  expect(trackTrackHeight(59)).toBe(52);
  expect(trackTrackHeight(20)).toBe(28);
  expect(trackTrackHeight(100)).toBe(64);
});
