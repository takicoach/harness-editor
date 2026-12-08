import type { ReactNode } from 'react';
import type { NativeTimelineClipRowProps } from './NativeTimelineClipRow';
import * as decorations from './trackEditing/NativeTimelineDecorations';

export type TrackVolumeProps = Pick<NativeTimelineClipRowProps, 'clip' | 'handlers' | 'pixels' | 'volumeTop' | 'volumeRowHeight' | 'volumeGrab' | 'volumePoint'>;

// Return the original elements so a layout change can still reconcile the same DOM node.
type Render<Props> = (props: Props) => ReactNode;

interface TrackTimelineDecorations {
  renderTrackTimelineNotice: Render<{ labelWidth: number; editNotice: string }>;
  renderTrackRulerTimecode: Render<{ text: ReactNode }>;
  renderTrackKindGap: Render<{ height: number }>;
  renderTrackLockStripes: Render<{ labelWidth: number }>;
  renderTrackInOutRow: Render<{ trackId: string; top?: number; height?: number }>;
  renderTrackVolume: Render<TrackVolumeProps>;
}

const parts: TrackTimelineDecorations = decorations;
export const { renderTrackTimelineNotice, renderTrackRulerTimecode, renderTrackKindGap, renderTrackLockStripes,
  renderTrackInOutRow, renderTrackVolume }:
  Partial<TrackTimelineDecorations> = parts;
