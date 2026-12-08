import type { ForwardRefExoticComponent, ReactNode, RefAttributes } from 'react';
import type { EditNote, EditNoteMarkerDetails, SequenceTrack } from '../../core/sequence/model';

import type { NativeTimecodeEntryHandle, NativeTimecodeEntryProps } from './timecodeEntry';
import { NativeTimecodeEntry } from './trackEditing/NativeTimecodeEntry';

type TimecodeControl = ForwardRefExoticComponent<NativeTimecodeEntryProps & RefAttributes<NativeTimecodeEntryHandle>>;
export const TrackTimecodeEntry: TimecodeControl | undefined = NativeTimecodeEntry;

// トラック配置とマーカーは本体に同梱（2026-11-29 段 2）。旧い「有無」の印は常に真の定数として残す（試験の skipIf と設定の既定値が読む）。
export const trackLayoutInstalled: boolean = true;
export const trackMarkersInstalled: boolean = true;
export const isTrackMarkerAction = (id: string): boolean =>
  id === 'add-marker' || id === 'remove-marker-at-playhead' || id === 'go-next-marker' || id === 'go-prev-marker';

export interface TrackHeaderProps {
  track: SequenceTrack;
  /** 番号（V1・A1…）。押すと対象の入／切を切り替える。 */
  number: string;
  /** トラック名を出すか（track-only は段を広げた時だけ）。 */
  showName: boolean;
  disabled: boolean;
  onToggleEnabled(): void;
  /** ソロにしているか（音声の段だけ使う。設計 §6・§13-5）。 */
  soloed: boolean;
  /** S を押した時。画面の状態だけを変えるので、応答待ち・試し中でも押せる。 */
  onToggleSolo(): void;
  /** 真なら S を押せない（試聴・試し差し替え中。状態は残る）。計画の未決 U5 の例外。 */
  soloDisabled?: boolean;
  /** 対象か。 */
  targeted: boolean;
  /** 番号の箱を押した時。文書は変えないので、応答待ち・試し中でも押せる（設計 §4(c)）。 */
  onToggleTarget(): void;
  sourceControls?:{destination:boolean;follows:boolean;onDestination():void;onFollow():void;canRoute:boolean};
  /** ロック中か（設計 §4(b)）。 */
  locked: boolean;
  /** 鍵を押した時。文書は変えないので、応答待ち・試し中でも押せる（設計 §4(c)）。 */
  onToggleLock(): void;
  /** Harness の見出しと同じ道具（上下移動・色・削除）。 */
  tools: ReactNode;
  /** Harness の見出しと同じ高さのつまみ。 */
  resizer: ReactNode;
  onPreparing?(): void;
}

export interface TrackSequenceMarkersProps {
  notes: readonly EditNote[];
  details?: Readonly<Record<string,EditNoteMarkerDetails>>;
  endFrame: number;
  frame: number;
  at: number;
  fps: number;
  canAddAtFrame: boolean;
  blocked: boolean;
  onAdd(text: string, frame: number, marker?: EditNoteMarkerDetails): Promise<boolean>;
  onUpdate(noteId: string, text: string, marker: EditNoteMarkerDetails): Promise<boolean>;
  onRemove(noteId: string): Promise<boolean>;
  onSeek(frame: number): void;
  onClose(): void;
}
