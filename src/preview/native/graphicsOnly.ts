import type { ClipContent } from '../../core/sequence/model';
import type { PlannedFrame } from '../../core/sequence/scenePlan';

export interface SceneRendererOptions { layers?: 'all' | 'graphics'; includeSubtitles?: boolean }
export function isGraphicContent(content: ClipContent, includeSubtitles: boolean): boolean {
  if (content.kind === 'telop') return includeSubtitles || content.data.manual === true;
  return content.kind === 'title' || (content.kind === 'shape'&&!content.adjustment);
}
export function graphicsOnlyScene(planned: PlannedFrame, includeSubtitles: boolean): PlannedFrame {
  return { ...planned, visuals: planned.visuals.filter(v => isGraphicContent(v.clip.content, includeSubtitles)), transitions: [] };
}
export function hasGraphics(planned: PlannedFrame, includeSubtitles: boolean): boolean {
  return planned.visuals.some(v => isGraphicContent(v.clip.content, includeSubtitles));
}
