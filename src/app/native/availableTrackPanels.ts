import { lazy, type ComponentType } from 'react';
import type {
  NativeCameraAnglesProps, NativeCameraDialogProps, NativeReframeDialogProps, NativeTrackMixDialogProps, NativeWorkspacePresetsDialogProps, NativeHistoryPanelProps, NativeInfoPanelProps, NativeEffectsPanelProps, NativeMarkersPanelProps
} from './trackPanelProps';
import { NativeCameraAngles as CameraAngles, NativeCameraDialog as CameraDialog } from './trackEditing/NativeCameraAngles';
import { NativeReframeDialog as ReframeDialog } from './trackEditing/NativeReframeDialog';
import { NativeTrackMixDialog as TrackMixDialog } from './trackEditing/NativeTrackMixDialog';
import { NativeWorkspacePresetsDialog as WorkspacePresetsDialog } from './trackEditing/NativeWorkspacePresetsDialog';

// トラック配置の部品。ダイアログは同期で、下部パネル 4 つは開いた時に読む。
// 型は以前の「無い時は undefined」のまま（呼ぶ側の分岐は段 5 で Harness 配置と一緒に外す）。
export const NativeCameraAngles: ComponentType<NativeCameraAnglesProps> | undefined = CameraAngles;
export const NativeCameraDialog: ComponentType<NativeCameraDialogProps> | undefined = CameraDialog;
export const NativeReframeDialog: ComponentType<NativeReframeDialogProps> | undefined = ReframeDialog;
export const NativeTrackMixDialog: ComponentType<NativeTrackMixDialogProps> | undefined = TrackMixDialog;
export const NativeWorkspacePresetsDialog: ComponentType<NativeWorkspacePresetsDialogProps> | undefined = WorkspacePresetsDialog;
export const NativeHistoryPanel = lazy(() => import('./trackEditing/NativeHistoryPanel').then(module => ({ default: module.NativeHistoryPanel as ComponentType<NativeHistoryPanelProps> })));
export const NativeInfoPanel = lazy(() => import('./trackEditing/NativeInfoPanel').then(module => ({ default: module.NativeInfoPanel as ComponentType<NativeInfoPanelProps> })));
export const NativeEffectsPanel = lazy(() => import('./trackEditing/NativeEffectsPanel').then(module => ({ default: module.NativeEffectsPanel as ComponentType<NativeEffectsPanelProps> })));
export const NativeMarkersPanel = lazy(() => import('./trackEditing/NativeMarkersPanel').then(module => ({ default: module.NativeMarkersPanel as ComponentType<NativeMarkersPanelProps> })));
