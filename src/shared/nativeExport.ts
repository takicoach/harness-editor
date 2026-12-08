export type NativeExportPhase = 'queued' | 'preparing' | 'audio' | 'rendering' | 'finalizing' | 'complete' | 'cancelled' | 'failed';
export interface NativeExportPreflight {
  checked:number;referenceCount:number;
  issues:Array<{assetId:string;name:string;message:string}>;
}
export interface NativeExportStatus {
  id: string; projectId: string; revision: number; contentHash: string; executionId: string | null;
  phase: NativeExportPhase; completedFrames: number; totalFrames: number; createdAt: string;
  audioProgress?: number; error?: string; notice?: string; downloadUrl?: string;finishedAt?:string;
  historical?: boolean;
  settings?:NativeExportSettings;outputResolution?:{width:number;height:number};
}
import type {RenderQuality,RenderResolution} from './renderPreset';
/** 'canvas' = HTML in Canvas with the browser's VideoEncoder (exportCanvas.ts). 'screenshot' = the screenshot path, asked
 * for by name. In a REQUEST, absent = the default: canvas where it can run, else the screenshot path (resolveExportEngine).
 * In a RECORD (frozen when the export is admitted) the engine is only ever 'canvas' or absent = the screenshot path, so
 * records stay exactly what they were before engines existed. */
export type NativeExportEngine='canvas'|'screenshot';
export const VIDEO_BITRATES_MBPS = [6, 12, 24] as const;
export type NativeExportBitrate = (typeof VIDEO_BITRATES_MBPS)[number];
export interface NativeExportSettings {
  resolution:RenderResolution; quality:RenderQuality; engine?:NativeExportEngine;
  /** Omitted means MP4; an omitted target bitrate keeps the quality-based encoder. */
  container?:'mov'; bitrateMbps?:NativeExportBitrate;
}
export const nativeExportExtension = (settings?: NativeExportSettings) => settings?.container ?? 'mp4';
export const nativeExportOutputName = (settings?: NativeExportSettings) => `output.${nativeExportExtension(settings)}`;
export const DEFAULT_NATIVE_EXPORT_SETTINGS:Readonly<NativeExportSettings>=Object.freeze({resolution:'full',quality:'high'});
export function nativeExportSettings(value:unknown):NativeExportSettings {
  if(value===undefined)return {...DEFAULT_NATIVE_EXPORT_SETTINGS};
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('書き出し設定が不正です');
  const item=value as Record<string,unknown>;
  if(Object.keys(item).some(key=>!['resolution','quality','engine','container','bitrateMbps'].includes(key))
    ||typeof item.resolution!=='string'||!['full','1080p','720p'].includes(item.resolution)||typeof item.quality!=='string'||!['high','standard','light'].includes(item.quality)
    ||item.engine!==undefined&&item.engine!=='canvas'&&item.engine!=='screenshot'
    ||item.container!==undefined&&item.container!=='mov'
    ||item.bitrateMbps!==undefined&&!(VIDEO_BITRATES_MBPS as readonly unknown[]).includes(item.bitrateMbps))throw new Error('書き出し設定が不正です');
  // Key order is part of the record: assertVerifiedSettings and the replay check compare JSON.
  return {resolution:item.resolution as RenderResolution,quality:item.quality as RenderQuality,...(item.engine==='canvas'||item.engine==='screenshot'?{engine:item.engine}:{}),
    ...(item.container==='mov'?{container:item.container}:{}),
    ...(item.bitrateMbps!==undefined?{bitrateMbps:item.bitrateMbps as NativeExportBitrate}:{})};
}
