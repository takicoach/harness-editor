// src/app/native/volumeLine.test.ts
import { describe, expect, it } from 'vitest';
import { SEQUENCE_API_COMMAND_TYPES } from '../../server/sequence/editRequest';
import { labDocument, throughServer, withMusic } from './editing/__fixtures__/lab';
import {
  PTL_CLIP_INSET, VOLUME_AREA_BOTTOM, VOLUME_AREA_TOP, VOLUME_DRAG_SLOP, VOLUME_FADER_POINTS, VOLUME_LINE_GRAB, VOLUME_LINE_THICKNESS,
  formatVolumeDb, planClipGain, volumeAfterDrag, volumeAreaHeight, volumeCommand, volumeDbAtT, volumeLineTop, volumeT,
} from './volumeLine';

/** 実測値の表を直接使う。−∞ → 1 は別に見る。 */
const MEASURED = [
  [15, 0], [12, 0.057], [9, 0.114], [6, 0.181], [3, 0.267], [0, 0.352], [-3, 0.448], [-6, 0.533], [-9, 0.6],
  [-12, 0.657], [-18, 0.752], [-24, 0.819], [-30, 0.867], [-40, 0.924], [-48, 0.952], [-60, 0.981],
] as const;

describe('実測の表（dB ↔ 範囲の中の割合 t。0 が上端、1 が下端。点の間は直線）', () => {
  it('表は実測の 17 点（+15 → 0 から −∞ → 1 まで）', () => {
    expect(VOLUME_FADER_POINTS).toEqual([...MEASURED, [-Infinity, 1]]);
  });
  it.each(MEASURED)('%s dB ↔ t %s（表の値そのもの）', (db, t) => {
    expect(volumeT(db)).toBeCloseTo(t, 10);
    expect(volumeDbAtT(t)).toBeCloseTo(db, 10);
  });
  it('点の間は直線（−1 dB → 0.384、−15 dB → 0.7045）', () => {
    expect(volumeT(-1)).toBeCloseTo(0.384, 10);
    expect(volumeT(-15)).toBeCloseTo(0.7045, 10);
    expect(volumeDbAtT(0.7045)).toBeCloseTo(-15, 10);
  });
  it('端の止め方: −∞ ↔ 1。+15 より上は 0、t が 0 以下は +15。−60 より下の有限の値は −60 の t、t が −60 の t（0.981）より大きければ −∞', () => {
    expect([volumeT(-Infinity), volumeDbAtT(1), volumeDbAtT(2)]).toEqual([1, -Infinity, -Infinity]);
    expect([volumeT(20), volumeDbAtT(-0.5)]).toEqual([0, 15]);
    expect([volumeT(-80), volumeDbAtT(0.99)]).toEqual([0.981, -Infinity]);
  });
  it('単調: dB が下がるほど t は増え、t が増えるほど dB は下がる', () => {
    const dbs = Array.from({ length: 750 }, (_, i) => 15 - i / 10);   // +15 … −59.9
    expect(dbs.filter(db => !(volumeT(db - 0.1) > volumeT(db)))).toEqual([]);
    const ts = Array.from({ length: 981 }, (_, i) => i / 1000);      // 0 … 0.980
    expect(ts.filter(t => !(volumeDbAtT(t + 0.001) < volumeDbAtT(t)))).toEqual([]);
  });
  it('往復で元に戻る（−60〜+12 を 0.1 dB 刻み）', () => {
    const dbs = Array.from({ length: 721 }, (_, i) => 12 - i / 10);
    expect(dbs.filter(db => Math.abs(volumeDbAtT(volumeT(db)) - db) > 1e-9)).toEqual([]);
  });
});

describe('音量の線の高さ（段の上から。範囲は名前の帯の下〜クリップの下端の 9 上。線の上端 = round(19 + 範囲の高さ × t)）', () => {
  it.each([
    [40, 12, 20], [40, 0, 23], [40, -12, 26], [40, -18, 27], [40, -30, 29], [40, -60, 30],
    [64, 12, 21], [64, 0, 31], [64, -12, 42], [64, -60, 53],
  ])('段 %i・%s dB → 段の上から %i', (row, db, top) => {
    expect(volumeLineTop(db, row)).toBe(top);
  });
  it('範囲の外の音量は −60〜+12 の端で止める（表の +15・−∞ までは行かない）', () => {
    expect([volumeLineTop(20, 40), volumeLineTop(-80, 40), volumeLineTop(-Infinity, 40)]).toEqual([20, 30, 30]);
  });
  it('範囲の高さ = 段 − 29（上 19 = クリップの top 1＋縁 1＋名前の帯 17、下 10 = 段とクリップの隙間 1＋実測 9）。いちばん低い段 28 でも 1', () => {
    expect([volumeAreaHeight(40), volumeAreaHeight(64), volumeAreaHeight(28)]).toEqual([11, 35, 1]);
    expect([VOLUME_AREA_TOP, VOLUME_AREA_BOTTOM, VOLUME_LINE_THICKNESS, VOLUME_LINE_GRAB, VOLUME_DRAG_SLOP, PTL_CLIP_INSET]).toEqual([19, 10, 2, 3, 3, 2]);
  });
});

describe('線を縦に引いた後の音量（掴んだ時の線から dy だけ線が動き、その位置の dB。1px あたりの dB は位置と段の高さで変わる。0.1 dB に丸める）', () => {
  it.each([
    ['段 40・上へ 3px: −12 → −1.0', -12, -3, 40, -1],
    ['段 40・上へ 4px: −12 → +2.1', -12, -4, 40, 2.1],
    ['段 40・下へ 3px: −12 → −41.6（範囲 11px の下寄りは 1px あたりの dB が大きい）', -12, 3, 40, -41.6],
    ['段 40・下へ 5px: 0 → −22.9', 0, 5, 40, -22.9],
    ['段 64・下へ 8px: −12 → −33.3', -12, 8, 64, -33.3],
    ['段 64・下へ 1px: 0 → −0.9（上の方は 1px ≒ 0.9 dB）', 0, 1, 64, -0.9],
    ['段 64・下へ 1px: −30 → −35（下の方は 1px ≒ 5 dB）', -30, 1, 64, -35],
    ['上へ 30px: −12 → +12 で止まる（表の上端 +15 まで行かない）', -12, -30, 40, 12],
    ['下へ 100px: −12 → −60 で止まる（表の下端 −∞ まで行かない）', -12, 100, 40, -60],
    ['動かさなければ元の値（丸めない）', -12.34, 0, 40, -12.34],
  ] as const)('%s', (_name, from, dy, row, expected) => {
    expect(volumeAfterDrag(from, dy, row)).toBe(expected);
  });
});

describe('NaN は黙って最下段・−∞ にしない', () => {
  it('線の高さの換算は NaN で null（線を出さない）。t も NaN のまま', () => {
    expect(volumeLineTop(Number.NaN, 40)).toBeNull();
    expect(volumeT(Number.NaN)).toBeNaN();
    expect(volumeAfterDrag(Number.NaN, 5, 40)).toBeNaN();
  });
  it('札の文字: −∞ は「-∞ dB」、+∞ は「∞ dB」、NaN は空文字', () => {
    expect([formatVolumeDb(-Infinity), formatVolumeDb(Infinity), formatVolumeDb(Number.NaN)]).toEqual(['-∞ dB', '∞ dB', '']);
  });
});

describe('引いている間の札の文字（実測: 小数 1 桁。+ は付けない）', () => {
  it.each([[12, '12.0 dB'], [5.1, '5.1 dB'], [0, '0.0 dB'], [-0.04, '0.0 dB'], [-1, '-1.0 dB'], [-22.9, '-22.9 dB'], [-60, '-60.0 dB']] as const)('%s → %s', (db, text) => {
    expect(formatVolumeDb(db)).toBe(text);
  });
});

describe('音量の命令（設計 §7「今の音量の命令をそのまま使う」＝インスペクターの「音量（dB）」と同じ update-clip）', () => {
  it('update-clip は画面から送れる命令の一覧（HTTP の許可一覧）に入っている', () => {
    expect(SEQUENCE_API_COMMAND_TYPES).toContain('update-clip');
  });
  it('音量だけを替えた content を送る。同じ値・音声でないクリップには命令を作らない', () => {
    const doc = withMusic(labDocument()), music = doc.clips.find(clip => clip.id === 'music')!;
    if (music.content.kind !== 'audio') throw new Error('音楽のクリップが音声ではない');
    expect(volumeCommand(music, -30)).toEqual({ type: 'update-clip', clipId: 'music', patch: { content: { ...music.content, settings: { gainDb: -30, muted: false, fadeInFrames: 0, fadeOutFrames: 0 } } } });
    expect(volumeCommand(music, -12)).toBeNull();
    expect(volumeCommand(music, Number.NaN)).toBeNull();
    expect(volumeCommand(doc.clips.find(clip => clip.id === 'a-v')!, -6)).toBeNull();
  });
  it.each([-30, -60, 12])('画面と同じ受け口（editRequest）を通り、文書の音量だけが %s dB に変わり、取り消し 1 回で戻る', db => {
    const doc = withMusic(labDocument()), music = doc.clips.find(clip => clip.id === 'music')!;
    const { after, restoredByOneUndo } = throughServer(doc, volumeCommand(music, db)!);
    const changed = after.clips.find(clip => clip.id === 'music')!;
    expect(changed.content.kind === 'audio' ? changed.content.settings : null).toEqual({ gainDb: db, muted: false, fadeInFrames: 0, fadeOutFrames: 0 });
    expect({ ...changed, content: null }).toEqual({ ...music, content: null });
    expect(after.clips.filter(clip => clip.id !== 'music')).toEqual(doc.clips.filter(clip => clip.id !== 'music'));
    expect(restoredByOneUndo).toBe(true);
  });
});


it('nudges selected audio gain in one edit, clamping the range and keeping volume points',()=>{
  const doc=labDocument(),audio=doc.clips.find(clip=>clip.id==='a-a')!,video=doc.clips.find(clip=>clip.id==='a-v')!;
  if(audio.content.kind!=='audio')throw new Error('音声が必要です');
  audio.content.settings.gainDb=11.5;
  audio.content.volumeCurve=[{at:0,level:.5}];
  expect(()=>planClipGain([audio,video],1,true,new Set([audio.trackId]))).toThrow(/ロック/);
  const command=planClipGain([audio,video],1,true,new Set())!;
  const {after,restoredByOneUndo}=throughServer(doc,command);
  expect(after.clips.find(clip=>clip.id===audio.id)?.content).toMatchObject({settings:{gainDb:12},volumeCurve:audio.content.volumeCurve});
  expect(after.clips.find(clip=>clip.id===video.id)).toEqual(video);
  expect(restoredByOneUndo).toBe(true);
  expect(planClipGain([video],1,true,new Set())).toBeNull();
});
