import type { ClipVisual, SequenceClip } from '../../core/sequence/model';
import { setStillColorGrade, stillColorGrade } from '../../core/sequence/renderExtras';

export type ClipColorSettings = Pick<ClipVisual, 'colorGrade' | 'lut'>;

export function isColorClip(clip: SequenceClip): boolean {
  return clip.content.kind === 'image' || clip.content.kind === 'video';
}

export function clipColorSettings(clip: SequenceClip): ClipColorSettings {
  const colorGrade = clip.content.kind === 'image' ? stillColorGrade(clip.visual) : clip.visual?.colorGrade;
  return {colorGrade, lut:clip.visual?.lut};
}

export function pasteColorGrade(visual: ClipVisual, target: SequenceClip, grade: ClipVisual['colorGrade']): void {
  const copied=grade&&structuredClone(grade);
  if (target.content.kind==='image') {
    if (copied) delete copied.selectiveHsl;
    setStillColorGrade(visual,copied);
  } else if (copied) visual.colorGrade=copied;
  else delete visual.colorGrade;
}
