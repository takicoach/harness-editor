import { memo, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { toneX } from './toneX';
import { hasRateRamp, isReverseMedia } from '../../core/sequence/mediaSourceTime';
import { clipEnd, isMediaContent, type SequenceClip, type SequenceDocument } from '../../core/sequence/model';
import type { ScenePlan } from '../../core/sequence/scenePlan';
import { NativeFilmstrip } from './NativeFilmstrip';
import { NativeTimelineWaveform } from './NativeWaveform';
import { waveformTileViewport } from './timelineTiles';
import { NARROW_CLIP_BELOW } from './densityLane';
import { clipSpeedPercent } from './speedScale';
import { clipHandleWidth, clipHandleHitWidth } from '../timeline/clipHandles';
import { Icon } from '../Icon';
import { renderTrackVolume } from './availableTrackTimelineDecorations';
import type { VolumePoint } from '../../core/sequence/model';

export function kindName(clip: SequenceClip): string { return clip.content.kind === 'audio' ? clip.content.role : clip.content.kind; }

/** 描画回数（検査用）。触っていないクリップの行は文書が変わっても描き直されないことを NativeTimelineClipRow.test.tsx が見る。 */
export const clipRowRenders = { count: 0 };
const linkBadge = <span className="native-clip-link"><Icon name="link" size={12} /></span>;

function trimEdge(button: HTMLElement): 'start' | 'end' | undefined {
  if (button.classList.contains('native-trim-start')) return 'start';
  if (button.classList.contains('native-trim-end')) return 'end';
}

/** 行から親へ返す操作。親は同じオブジェクトを渡し続ける（中身は最新の関数を ref 経由で呼ぶ）ので、行のメモ化を壊さない。 */
export interface ClipRowHandlers {
  pointerDown(event: PointerEvent<HTMLElement>, clip: SequenceClip, edge?: 'start' | 'end'): void;
  trimKey(event: KeyboardEvent<HTMLButtonElement>, clip: SequenceClip, edge: 'start' | 'end'): void;
  select(clip: SequenceClip): void;
  /** 音量の線のつかめる帯を押した時（追加の編集配置系の音声クリップ。設計 §7・§13-10）。 */
  volumeDown(event: PointerEvent<HTMLElement>, clip: SequenceClip, point?:number): void;
  removeVolumePoint?(clip:SequenceClip,point:number):void;
}

export interface NativeTimelineClipRowProps {
  clip: SequenceClip;
  projectId: string;
  /** 映像クリップの見えている行だけ（フィルムストリップが読む）。ほかは undefined にして、文書が変わっても行を描き直さない。 */
  document?: SequenceDocument;
  showName?: boolean;
  steel?: boolean;
  labelInView: boolean;
  compound?: boolean;
  labelSwatch?: string;
  /** 音声クリップの見えている行だけ（波形が読む）。 */
  plan?: ScenePlan | null;
  pixels: number; start: number; duration: number; sourceShift: number;
  dragging: boolean; settling: boolean; selected: boolean; trial: boolean; muted: boolean; blocked: boolean;
  trackVisible: boolean; viewLeft: number; viewWidth: number; waveHeight: number; displayGain: number; held?: boolean;
  labelWidth: number; settlingZ: number;
  /** 段の色の名前（追加の編集配置系だけ）。波形の描き直しに使う。 */
  palette?: string;
  /** 追加の編集配置系の音声クリップの音量の線（設計 §7・§13-10）。クリップの中身の上端から線の上端までの px。無ければ線を出さない。 */
  volumeTop?: number;
  /** 真なら線をつかめる（選択工具の時）。偽なら線は表示だけで、押すと下のクリップの操作になる。 */
  volumeGrab?: boolean;
  volumeRowHeight?:number;
  effectDrop?:boolean;
  volumePoint?:{removeAt:number|null;value:VolumePoint};
  handlers: ClipRowHandlers;
}

/**
 * タイムラインのクリップ 1 行（通常表示）。props は値か親が固定したオブジェクトだけなので、文書が変わっても
 * 触っていないクリップ（同じオブジェクトのまま届く。第3弾の rebuild と手元適用）の行は React.memo が描き直しを省く。
 */
export const NativeTimelineClipRow = memo(function NativeTimelineClipRow(p: NativeTimelineClipRowProps) {
  clipRowRenders.count++;
  const { clip, handlers } = p;
  const timing = isReverseMedia(clip) ? '逆再生' : hasRateRamp(clip) ? '途中の速度変更' : undefined;
  const timingNotice = timing ? `${timing}（${clip.content.kind === 'audio' ? '波形' : 'コマ絵'}は表示できません）` : undefined;
  const rate=p.steel&&!timing&&isMediaContent(clip.content)?clip.content.rate:undefined;
  const speed=rate&&rate.num!==rate.den?`${clipSpeedPercent(rate.num,rate.den)}%`:undefined;
  // A captured edge remains mounted while its live width shrinks; evaluate the next hit area after commit.
  const handleWidth = clipHandleWidth(Math.max(3, clip.durationFrames * p.pixels), 7);
  const handleHit = clipHandleHitWidth(Math.max(3, clip.durationFrames * p.pixels));
  const handleStyle = { width: handleWidth ?? undefined, display: handleWidth === null ? 'none' : undefined, '--native-trim-hit': handleHit === null ? undefined : `${handleHit}px` } as CSSProperties;
  const visibleWave = clip.content.kind === 'audio' && p.trackVisible ? waveformTileViewport(p.start, p.duration, p.pixels, p.viewLeft, p.viewWidth, p.labelWidth) : null;
  const audio=clip.content.kind==='audio'?clip.content:null;
  const pointerDown = (event: PointerEvent<HTMLElement>) => handlers.pointerDown(event, clip, trimEdge(event.currentTarget));
  const trimKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const edge = trimEdge(event.currentTarget);
    if (edge) handlers.trimKey(event, clip, edge);
  };
  return <div role="button" tabIndex={0} title={timingNotice} data-native-settling={p.settling ? 'true' : undefined} aria-label={`${clip.name} ${clip.startFrame}〜${clipEnd(clip)}フレーム${p.compound?'（まとめ）':''}${p.trial ? '（試し中）' : ''}${timingNotice ? `、${timingNotice}` : speed ? `、速度 ${speed}` : ''}`} aria-pressed={p.selected}
    data-native-clip-compound={p.compound?'' : undefined}
    data-native-clip-id={clip.id} data-native-effect-drop={p.effectDrop?'true':undefined} data-clip-disabled={clip.enabled === false ? '' : undefined} data-clip-label={p.labelSwatch ? '' : undefined} className={`native-clip native-clip-${kindName(clip)} ${p.selected ? 'is-selected' : ''} ${p.muted ? 'is-muted' : ''}${p.trial ? ' native-clip-trial' : ''}`}
    {...(Math.max(3, p.duration * p.pixels) < NARROW_CLIP_BELOW ? { 'data-narrow': 'true' } : {})}
    style={{ left: p.labelWidth + p.start * p.pixels, ...toneX(p.labelWidth + p.start * p.pixels), width: Math.max(3, p.duration * p.pixels),
      '--clip-label-swatch':p.labelSwatch, ...(p.dragging ? { opacity: .7 } : {}), ...(p.settling ? { zIndex: p.settlingZ } : {}) } as CSSProperties}
    onPointerDown={pointerDown} onKeyDown={event => { if (event.key === 'Enter') handlers.select(clip); }}>
    {!timing && clip.content.kind === 'video' && p.trackVisible && p.document && <NativeFilmstrip document={p.document} projectId={p.projectId} clip={clip} sourceOffsetFrames={p.sourceShift} displayStartFrame={p.start} displayDuration={p.duration} pixelsPerFrame={p.pixels} scrollLeft={p.viewLeft} viewportWidth={p.viewWidth} labelWidth={p.labelWidth} tiled frozen={p.dragging} held={p.held} />}
    <button type="button" className="native-trim native-trim-start" style={handleStyle} disabled={p.blocked}
      aria-label={`${clip.name}の開始位置を調整`} onPointerDown={pointerDown} onKeyDown={trimKeyDown} />
    {p.labelInView && (p.showName !== false || clip.linkGroupId || timing || speed) && <span className="native-clip-name">
      {p.compound&&<small className="native-clip-compound" aria-hidden="true">まとめ</small>}
      {clip.linkGroupId && linkBadge}
      {p.showName !== false && (speed?<span data-native-clip-title>{clip.name}</span>:clip.name)}
      {speed&&<span data-native-clip-speed>{speed}</span>}{timing && `（${timing}）`}
    </span>}
    {!timing && audio && p.plan && <NativeTimelineWaveform projectId={p.projectId} clip={clip} plan={p.plan} viewport={visibleWave} dragging={p.dragging} height={p.waveHeight} displayGain={p.displayGain} sourceOffsetFrames={p.sourceShift} displayStartFrame={p.start} displayDuration={p.duration} palette={p.palette} />}
    {renderTrackVolume && (p.volumeTop !== undefined || p.volumeRowHeight !== undefined) &&
      renderTrackVolume(p)}
    <button type="button" className="native-trim native-trim-end" style={handleStyle} disabled={p.blocked}
      aria-label={`${clip.name}の終了位置を調整`} onPointerDown={pointerDown} onKeyDown={trimKeyDown} />
  </div>;
});
