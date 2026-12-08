/**
 * タイムラインの縦横の配置を決める唯一の場所。
 * 見出しの幅・目盛りの高さ・補助の行（「カットした部分」）・各段の上端と外寸・映像と音声の間の帯を返す。
 * 描画・縦の表示範囲の判定・ドラッグの座標・全体表示・追従・端のスクロールは、ここが返す値だけを読む。
 * 'harness' の値は今の Harness の配置と 1px も変えない。
 */
import type { EditStyle } from '../layout/editStylePref';

/** タイムラインの見た目の種類。'track'・'track-only' は追加の編集配置の編集タブだけ。 */
export type TimelineChrome = 'harness' | 'track' | 'track-only';

export interface TimelineMetrics {
  chrome: TimelineChrome;
  /** 左の見出しの幅（時間の領域の左端）。 */
  labelWidth: number;
  /** 目盛りの高さ（下の線を含む）。 */
  rulerHeight: number;
  /** 「カットした部分」の行の高さ。 */
  cutLaneHeight: number;
  /** 「カットした部分」の行を出せるか（track-only は出さない）。 */
  showsCutLane: boolean;
  /** 段の下の区切りの太さ。段の外寸 = 段の高さ + これ。Harness は区切りを段の高さに含めているので 0。 */
  rowSeparator: number;
  /** 映像の段と音声の段の間の帯の高さ。 */
  kindGap: number;
  /** トラック名を出す段の高さの下限（track-only だけ 60。ほかは常に出す）。 */
  nameMinHeight: number;
}

const METRICS: Record<TimelineChrome, TimelineMetrics> = {
  harness: { chrome: 'harness', labelWidth: 132, rulerHeight: 36, cutLaneHeight: 34, showsCutLane: true, rowSeparator: 0, kindGap: 0, nameMinHeight: 0 },
  track: { chrome: 'track', labelWidth: 204, rulerHeight: 30, cutLaneHeight: 34, showsCutLane: true, rowSeparator: 1, kindGap: 5, nameMinHeight: 0 },
  'track-only': { chrome: 'track-only', labelWidth: 204, rulerHeight: 30, cutLaneHeight: 34, showsCutLane: false, rowSeparator: 1, kindGap: 5, nameMinHeight: 60 },
};

export function timelineMetrics(chrome: TimelineChrome): TimelineMetrics {
  return METRICS[chrome];
}

/** 画面の配置（追加の編集配置の編集タブか）と保存値から見た目の種類を決める。 */
export function chromeFor(trackLayout: boolean, style: EditStyle): TimelineChrome {
  if (!trackLayout) return 'harness';
  return style === 'track-only' ? 'track-only' : 'track';
}

export interface TimelineRowInput { kind: 'visual' | 'audio'; height: number }
export interface TimelineLayoutInput {
  chrome: TimelineChrome;
  /** 「カットした部分」の行を出したいか（出せない種類では無視する）。 */
  cutsLane: boolean;
  /** 目盛りと補助の行の下、最初の段の上に足す高さ（仕上げの指示・カットの段・位置の確認）。 */
  extraTop: number;
  /** 画面の上から順の段（読み込み中の仮の段を含む）。height は段の高さ（区切りを含まない）。 */
  rows: readonly TimelineRowInput[];
}
export interface TimelineRowBox { top: number; height: number; outer: number }
export interface TimelineLayout extends TimelineMetrics {
  /** 「カットした部分」の行を実際に出すか。 */
  cutsLane: boolean;
  tracksTop: number;
  rows: readonly TimelineRowBox[];
  /** 映像と音声の間の帯の上端（無ければ null）。 */
  kindGapTop: number | null;
  bottom: number;
}

export function timelineLayout(input: TimelineLayoutInput): TimelineLayout {
  const metrics = METRICS[input.chrome], cutsLane = input.cutsLane && metrics.showsCutLane;
  const tracksTop = metrics.rulerHeight + (cutsLane ? metrics.cutLaneHeight : 0) + input.extraTop;
  const rows: TimelineRowBox[] = [];
  let top = tracksTop, kindGapTop: number | null = null;
  for (let index = 0; index < input.rows.length; index++) {
    const row = input.rows[index]!;
    if (metrics.kindGap > 0 && index > 0 && row.kind === 'audio' && input.rows[index - 1]!.kind === 'visual') { kindGapTop = top; top += metrics.kindGap; }
    const outer = row.height + metrics.rowSeparator;
    rows.push({ top, height: row.height, outer });
    top += outer;
  }
  return { ...metrics, cutsLane, tracksTop, rows, kindGapTop, bottom: top };
}

/** トラックの番号（表示だけ。保存しない。設計 §5）。文書の順に映像 V1…・音声 A1…。 */
export function trackNumbers(tracks: readonly { id: string; kind: 'visual' | 'audio' }[]): Map<string, string> {
  let visual = 0, audio = 0;
  return new Map(tracks.map((track): [string, string] => [track.id, track.kind === 'visual' ? `V${++visual}` : `A${++audio}`]));
}

/** 音声メーターの枠の幅（設計 §3）。 */
export const AUDIO_METER_WIDTH = 110;
/** 時間の領域（見出しとメーターを除いた幅）がこれを下回る時はメーターを畳む（設計 §13-3）。 */
export const MIN_TIME_AREA_WIDTH = 360;

/** タイムラインの欄の内側の幅から、音声メーターを出すかを決める。Harness の見た目（Harness の配置・仕上げタブ）では出さない。 */
export function audioMeterShown(chrome: TimelineChrome, panelWidth: number): boolean {
  return chrome !== 'harness' && panelWidth - timelineMetrics(chrome).labelWidth - AUDIO_METER_WIDTH >= MIN_TIME_AREA_WIDTH;
}
