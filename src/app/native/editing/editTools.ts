import type { EditStyle } from '../../layout/editStylePref';
import type { WorkspaceMode } from '../../layout/layoutPreset';
import { MAX_PX_PER_FRAME } from '../../timeline/timelineGeometry';
import type { NativeTool } from '../NativeTimeline';

const HARNESS_TOOLS: readonly NativeTool[] = ['select', 'razor', 'range'];
const TRACK_TOOLS: readonly NativeTool[] = ['select', 'track-select', 'track-select-back', 'ripple', 'roll', 'fit-duration-by-speed', 'razor', 'slip', 'slide', 'range', 'hand', 'zoom', 'rect-mask', 'ellipse-mask'];

/** そのタブで使える工具。編集タブ（常にトラック配置）は全部、確認・仕上げタブは選択・分割・なぞってカット。style は工具を変えない。 */
export function toolsFor(mode: WorkspaceMode, _style?: EditStyle): readonly NativeTool[] {
  return mode === 'edit' ? TRACK_TOOLS : HARNESS_TOOLS;
}

export const ZOOM_STEP = 2;
/** ズームを 1 段。下限は全体表示の倍率（minZoom）、上限は 1 コマあたりの最大ピクセル。 */
export function zoomStep(zoom: number, direction: 1 | -1, minZoom: number): number {
  const next = direction > 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP;
  return Math.min(MAX_PX_PER_FRAME, Math.max(minZoom, next));
}

export const ZOOM_DRAG_SLOP = 5;

/** The source and destination are viewport offsets, measured from the visible left edge including the track header. */
export function timelineToolZoom(
  viewport: { zoom: number; minZoom: number; gutter: number; width: number },
  down: number,
  up: number,
  zoomOut: boolean,
) {
  const { zoom, minZoom, gutter, width } = viewport;
  const start = Math.min(width, Math.max(gutter, down));
  const end = Math.min(width, Math.max(gutter, up));
  const distance = Math.abs(end - start);
  if (distance < ZOOM_DRAG_SLOP) return { zoom: zoomStep(zoom, zoomOut ? -1 : 1, minZoom), start, destination: start };
  return {
    zoom: Math.min(MAX_PX_PER_FRAME, Math.max(minZoom, zoom * (width - gutter) / distance)),
    start: Math.min(start, end),
    destination: gutter,
  };
}
