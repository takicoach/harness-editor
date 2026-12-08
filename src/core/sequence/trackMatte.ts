import { isIdentityColorGrade, type ColorGrade } from '../colorGrade';
import { usesStillColorPipeline } from './renderExtras';
import { clipEnd, type SequenceClip, type SequenceDocument } from './model';

export function isSaturationOnlyGray(grade: ColorGrade | undefined): boolean {
  return grade?.saturation === -100 && isIdentityColorGrade({ ...grade, saturation: 0 });
}

export function isTrackMatteSource(clip: SequenceClip, legacyImage: boolean): boolean {
  const content=clip.content;
  const look=clip.visual?.look;
  return (content.kind==='video'&&!clip.visual?.chromaKey)||(content.kind==='shape'&&!content.adjustment)||
    (content.kind==='image'&&!legacyImage&&(content.style??'plain')==='plain'&&
      (usesStillColorPipeline(clip)||isIdentityColorGrade(look?.grade)||isSaturationOnlyGray(look?.grade))&&!(look?.edge&&look.edge.width>0));
}

export function unsupportedMatteSources(doc: SequenceDocument, clip: SequenceClip, trackId: string): SequenceClip[] {
  return doc.clips.filter(source => source.trackId===trackId&&source.enabled!==false&&
    source.startFrame<clipEnd(clip)&&clipEnd(source)>clip.startFrame&&!isTrackMatteSource(source,!!doc.rendering?.imageComponentAssetId));
}

export function trackMatteExportNotice(doc: SequenceDocument): string | undefined {
  const enabled=new Set(doc.tracks.filter(track=>track.enabled).map(track=>track.id));
  for(const clip of doc.clips){
    const id=clip.visual?.trackMatte?.trackId;
    if(id&&clip.enabled!==false&&enabled.has(id)&&enabled.has(clip.trackId)&&clip.startFrame<doc.sequenceEndFrame&&
        unsupportedMatteSources(doc,clip,id).some(source=>source.startFrame<doc.sequenceEndFrame))
      return 'マットに使えないクリップは切り抜きの元から外して書き出しました。';
  }
}

/** Canvas image data has straight RGB and a separate alpha channel. */
export function luminanceToAlpha(rgba: Uint8ClampedArray): void {
  for(let offset=0;offset<rgba.length;offset+=4){
    const brightness=(rgba[offset]!*.2126+rgba[offset+1]!*.7152+rgba[offset+2]!*.0722)/255;
    rgba[offset+3]=rgba[offset+3]!*brightness;
  }
}
