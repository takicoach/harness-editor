import type { AudioTrackMix, SequenceClip, SequenceDocument, SequenceTrack } from '../../core/sequence/model';
import type { ReframeRatio } from '../../core/sequence/reframe';
import type { SequenceHistory } from '../../core/sequence/session';
import type { NativeCommand } from './api';
import type { TrackLocks } from './editing/trackLock';
import type { NativeWorkspaceArrangement } from './viewState';

export interface NativeCameraAnglesProps {
  document:SequenceDocument;projectId:string;frame:number;clips:readonly SequenceClip[];disabled:boolean;onAngle(angle:number):void;keyLabel(angle:number):string|null;
}
export interface NativeCameraDialogProps {videos:readonly SequenceClip[];audio:readonly SequenceClip[];
  onClose():void;onCreate(audioId:string|null):Promise<boolean>;
}
export interface NativeReframeDialogProps {
  projectName:string;onClose():void;onOpen(id:string):void;
  onCopy(name:string,ratio:ReframeRatio,signal:AbortSignal):Promise<{id:string;warnings:string[]}>;
}
export interface NativeTrackMixDialogProps {track:SequenceTrack;onSave(value:AudioTrackMix):Promise<boolean>;onClose():void}
export interface NativeWorkspacePresetsDialogProps {
  arrangement:NativeWorkspaceArrangement;onApply(value:NativeWorkspaceArrangement):Promise<boolean>;onClose():void;
}
export interface NativeHistoryPanelProps {
  history: SequenceHistory | undefined; disabled: boolean; failed: boolean; onRetry(): void; onJump(target: number): void;
}
export interface NativeInfoPanelProps { document: SequenceDocument; selected: readonly string[]; frame: number }
export interface NativeEffectsPanelProps {
  document: SequenceDocument;
  selected: readonly string[];
  locks: TrackLocks;
  /** 他の編集の入口と同じ守り（確認中・処理中・ロック中・サムネ編集中など）。 */
  blocked: boolean;
  onApply(command: NativeCommand): Promise<boolean>;
}
export interface NativeMarkersPanelProps {
  document: SequenceDocument;
  frame: number;
  /** 押した時の今の再生位置（再生中の frame は 1 秒に数回しか変わらない）。無ければ frame。 */
  readFrame?(): number;
  blocked: boolean;
  onSeek(frame: number): void;
  onAdd(text: string, frame: number): Promise<boolean>;
  onRename(noteId: string, text: string): Promise<boolean>;
  onRemove(noteId: string): Promise<boolean>;
}
