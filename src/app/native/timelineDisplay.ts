export const TIMELINE_DISPLAY_ITEMS = [
  ['names', 'クリップ名を表示'],
  ['waveforms', '波形を表示'],
  ['thumbnails', 'コマ絵を表示'],
  ['markers', 'マーカーを表示'],
] as const;

export type TimelineDisplayOptions = Record<(typeof TIMELINE_DISPLAY_ITEMS)[number][0], boolean>;
export const DEFAULT_TIMELINE_DISPLAY: TimelineDisplayOptions = {
  names: true, waveforms: true, thumbnails: true, markers: true,
};

export const TIMELINE_SNAP_DISTANCES = [[3,'近い'],[6,'標準'],[10,'遠い']] as const;
export const DEFAULT_SNAP_DISTANCE_PX = 6;
