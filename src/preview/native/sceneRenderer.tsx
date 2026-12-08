import { sequenceAssetUrl } from '../../shared/sequenceAssetUrl';
import {featheredMaskStyle,shapeMaskStyle} from './shapeMaskStyle';
import {activeVisualMasks,isMaskInverted} from '../../core/sequence/visualMask';
import { playbackRasterSize, type PlaybackRasterScale } from './playbackRaster';
import React, { Component, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { CaptureFrameProvider, setStaticFileResolver } from '../../captureRuntime';
import { CaptureTelopLayer, CaptureTitleLayer } from '../../capturePage/layers';
import { animStyleAt, DEFAULT_FADE } from '../../core/elementAnim';
import { stillColorGrade, usesStillColorPipeline } from '../../core/sequence/renderExtras';
import { isIdentityColorGrade } from '../../core/colorGrade';
import { canonicalJson } from '../../core/thumbnail/json';
import type { ClipVisual, SequenceAsset, SequenceClip, SequenceDocument, VisualMask } from '../../core/sequence/model';
import { ScenePlan, type PlannedVisual } from '../../core/sequence/scenePlan';
import { timeNumber } from '../../core/sequence/time';
import { pickTelopExport, type TelopComponent } from '../loadTelopComponent';
import { pickInsertImageExport, type InsertImageComponent } from '../loadInsertImageComponent';
import { NativeCompositor } from './compositor';
import { Mp4FrameSource, httpByteSource, nativeDecodeStats, type AcquiredFrame } from './mp4FrameSource';
import { sourcesToRelease, videoSourceKey, videoSourceUses, type FrameSpan, type NativeFrameSample, type RendererSourceOptions } from './exportSourceRelease';
import { parseCube, type CubeLut } from './lut';
import { NativeText } from './NativeText';
import { NativeImage } from './NativeImage';
import { NativeShape } from './NativeShape';
import { applyTrackMattes } from './trackMatteRaster';
import { isTrackMatteSource } from '../../core/sequence/trackMatte';
import {activeTextAppearance,textComponentId} from '../../core/sequence/textStyle';
import type { TelopSegment } from '../../core/types';
import { graphicsOnlyScene, type SceneRendererOptions } from './graphicsOnly';
import {fitDecodedVideo,fitDecodedImage,unplaceBorderBox,staticTextBorderSize,assertRenderableGraphicPosition,measurableGraphicBox,type LocalVisualBounds,type RenderedSceneGeometry,type RenderedVideoGeometry} from './renderGeometry';
import {textGeometryIssue} from './textGeometry';
import {titleGeometryIssue} from './titleGeometry';
import { previewResourceError } from './previewError';
import { measureHitRegions, type PreviewHitRequest, type PreviewHitSnapshot } from './hitMeasurement';
import { measureLegacyVisuals, type LegacyMeasurementRequest, type LegacyMeasurementSnapshot } from './legacyMeasurement';
import { applyLegacyCaptionFont } from '../legacyCaptionFont';
import { pinGenericFonts } from '../genericFontPinning';
import {expandBounds,textInkInsets} from '../../core/textDecoration';

const fill: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%' };
// Per renderer: budget each reusable PNG and its decoded RGBA separately from the mounted frame.
const STILL_COLOR_BYTES = 256 * 1024 * 1024;
const STILL_COLOR_ENTRIES = 64;
const LUT_CACHE_ENTRIES = 8;
const LUT_RECHECK_MS = 5_000;
// Retain the last file check with a baked raster even if its parsed table is evicted.
type LutCheck = { until: number; failure?: {error: unknown} };
type StillRaster = { url: string; bytes: number; lutCheck?: LutCheck };
type CachedLut = { table?: CubeLut; check: LutCheck };

function stillColorKey(clip: SequenceClip, src: string, lut: ClipVisual['lut']): string {
  return JSON.stringify([src, canonicalJson(stillColorGrade(clip.visual)), lut?.assetId, lut?.intensity]);
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob ? resolve(blob) : reject(Error('補正した画像を保存できません')), 'image/png'));
}
function clipLayer(visual: PlannedVisual, config: {width:number;height:number;fps:number}, node: ReactNode, mask?: React.CSSProperties, matteSources?: ReadonlySet<string>) {
  const {clip,effectFrame,effectDuration}=visual;
  const mode=clip.visual?.blendMode;
  const mixBlendMode=mode === 'add' ? 'plus-lighter' : (mode === 'normal' ? undefined : mode);
  const matte: React.CSSProperties | undefined=matteSources&&clip.visual?.trackMatte?{
    maskImage:mask?.maskImage?`${mask.maskImage}, var(--native-track-matte, none)`:'var(--native-track-matte, none)',
    maskSize:'100% 100%',maskMode:mask?.maskImage?'alpha, luminance':'luminance',maskRepeat:'no-repeat',...(mask?.maskImage?{maskComposite:'intersect'}:{}),
  }:undefined;
  return <div key={clip.id} data-native-clip={clip.id} style={{...fill,isolation:'isolate',pointerEvents:'none',mixBlendMode,...mask,...matte,
    ...(matteSources?.has(clip.trackId)?{visibility:'hidden'}:{})}}>
    <CaptureFrameProvider frame={effectFrame} videoConfig={{...config,durationInFrames:effectDuration}}>{node}</CaptureFrameProvider>
  </div>;
}
/** 利用者の部品（自作テロップ・画像部品・旧形式の部品ファイル）へ渡す入れ子のデータ。プレビューは親の計画をそのまま受け取るので（設計 §2-5）、
 * 部品が instanceof Array などで判定しても今までどおり動くよう、この画面のレルムの物に複製して渡す。元はクリップの変更不可の値なので、値ごと（＝クリップごと）に1回だけ複製し、
 * 変更不可も保つ。この画面の計画（書き出し・外からの文書）は複製しない。 */
const ownRealm=new WeakMap<object,object>();
function ownRealmValue<T>(value:T):T {
  if(!value||typeof value!=='object'||value instanceof Object)return value;
  let copy=ownRealm.get(value);if(!copy){copy=deepFreeze(structuredClone(value));ownRealm.set(value,copy);}return copy as T;
}
function deepFreeze<T>(value:T):T {
  if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))deepFreeze(child);}
  return value;
}
class DrawingBoundary extends Component<{ children: ReactNode; failed: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.failed(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** Same explicit-frame DOM/GPU renderer for interactive playback and reference export. */
export class NativeSceneRenderer {
  private readonly root: Root;
  private readonly mount = document.createElement('div');
  private readonly drawingRoot = this.mount.attachShadow({ mode: 'open' });
  private readonly scratch = document.createElement('canvas');
  private readonly gpu: NativeCompositor;
  private decoders = new Map<string, Promise<Mp4FrameSource>>();
  /** Opened sources of the decoders Map, for releasing them (export only). */
  private opened = new Map<string, Mp4FrameSource>();
  private uses: {plan: ScenePlan; spans: Map<string, FrameSpan[]>} | undefined;
  private bundles = new Map<string, Promise<Record<string, unknown>>>();
  private luts = new Map<string, CachedLut>();
  private gradedStills = new Map<string, StillRaster>();
  private stillColorBytes = 0;
  private stillDocument?: SequenceDocument;
  private mountedStillKeys = new Set<string>();
  private renderGeneration = 0;
  private buffers = new Map<string, HTMLCanvasElement>();
  private imageMasks = new Map<string,{mask:VisualMask;extras:ClipVisual['extraMasks'];inverted:boolean;width:number;height:number;scale:number;style:React.CSSProperties}>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly abort = new AbortController();
  private disposed = false;
  private drawingError: Error | undefined;
  private errorRevision = -1;
  private boundaryGeneration = 0;
  /** Export only (options.freshTree): every draw mounts a new tree. */
  private draws = 0;
  /** Measurement only (renderPage harnessNativeFrameTiming): where the last draw spent its time, in ms per phase. */
  private lastTiming: Record<string, number> | null = null;
  lastDrawTiming(): Record<string, number> | null { return this.lastTiming; }
  private stillColorBakes = 0;
  private restoreCaptionFonts: () => void = () => {};
  private renderedGeometry:RenderedSceneGeometry|null=null;
  private measurement: {geometry:RenderedSceneGeometry;visuals:readonly PlannedVisual[];isCurrent:()=>boolean;drawSerial:number}|null=null;
  /** 描き終えた回数。親（NativePreview）が自分の記録と突き合わせ、別の描画の箱を使わない。 */
  private completedDraws=0;
  drawSerial():number {return this.completedDraws;}
  /** 頼まれた時だけ読む当たり領域（設計書 §3.1）。毎コマの elements とは別の読み口。 */
  measureHits(request:PreviewHitRequest):PreviewHitSnapshot|null {
    const snapshot=this.measurement;
    if(this.disposed||!snapshot||!snapshot.isCurrent())return null;
    return measureHitRegions(this.drawingRoot,this.mount,snapshot.geometry,snapshot.visuals,snapshot.drawSerial,request);
  }
  geometry():RenderedSceneGeometry|null {return this.renderedGeometry;}
  private samples: NativeFrameSample[] = [];
  /** The source sample each video layer of the last drawn frame used, in layer order (export measurement). */
  frameSamples(): NativeFrameSample[] { return structuredClone(this.samples); }
  measureLegacy(request:LegacyMeasurementRequest):LegacyMeasurementSnapshot|null {
    const snapshot=this.measurement;
    if(this.disposed||!snapshot||!snapshot.isCurrent())return null;
    return measureLegacyVisuals(this.drawingRoot,this.mount,snapshot.geometry,snapshot.visuals,request);
  }

  constructor(readonly container: HTMLElement, readonly projectId: string,
    private readonly assetUrl: (assetId: string, component?: boolean) => string = (assetId, component) => sequenceAssetUrl(projectId, assetId, component),
    /** Export only (renderPage with retain=N): per-source retention and releasing sources.
     * The preview passes nothing and keeps the default byte budget and every source open. */
    private readonly sources: RendererSourceOptions = {},
    /** freshTree (export only): draw every frame into newly created elements. Chromium draws an element that has
     * changed (opacity, translate) differently ever after: text that faded in keeps other edge pixels than the same
     * text drawn on a page that never saw the fade, by up to 2 steps, and an icon in a panel moved by a pixel (up to
     * 180). An export frame must depend on its frame number only, not on the frames this page drew before (parallel
     * workers draw from other places in the sequence). The preview
     * keeps its elements between frames.
     * layers/includeSubtitles (the optional layout overlay only, graphicsOnly.ts): draw graphics layers only on a transparent
     * background. Absent, every layer is drawn on the document background. */
    private readonly options: { freshTree?: boolean; previewLutRecovery?: boolean;
      onDrawStage?: (stage: 'decode' | 'compose') => void; onGpuContextLost?: () => void } & SceneRendererOptions = {}) {
    this.mount.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility';
    container.appendChild(this.mount); this.root = createRoot(this.drawingRoot); this.gpu = new NativeCompositor(this.scratch);
    if (options.onGpuContextLost) this.scratch.addEventListener('webglcontextlost', options.onGpuContextLost);
  }
  gpuContextLost(): boolean { return this.gpu.contextLost(); }
  private asset(document: SequenceDocument, id: string): SequenceAsset {
    const asset = document.assets.find(a => a.id === id); if (!asset) throw new Error('描画する素材が見つかりません'); return asset;
  }
  private async bundle(id: string): Promise<Record<string, unknown>> {
    let bundle = this.bundles.get(id);
    if (!bundle) {
      bundle = (async () => {
        const response = await fetch(this.assetUrl(id, true), { signal: this.abort.signal });
        if (!response.ok) throw previewResourceError('保存した描画部品を読み込めません', response.status, 'component', this.assetUrl(id, true));
        const url = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
        try { return await import(/* @vite-ignore */ url); } finally { URL.revokeObjectURL(url); }
      })();
      // A transient failure (network blip, dev HMR racing the blob import, ...)
      // must not stay cached: the Map is keyed by componentAssetId, so every
      // later frame for every telop clip on that style would replay the same
      // rejection forever, freezing the preview on its last good frame while
      // the document (and the caption panel's text) keeps changing underneath
      // it. Evict on rejection so the next render retries the fetch.
      bundle.catch(() => { if (this.bundles.get(id) === bundle) this.bundles.delete(id); });
      this.bundles.set(id, bundle);
    }
    return bundle;
  }
  private async clipLut(lut: NonNullable<ClipVisual['lut']>, active: Set<string>, recheck = false, baked?: StillRaster) {
    const url = this.assetUrl(lut.assetId);
    active.add(url);
    const entry: CachedLut = this.luts.get(url) ?? {check:baked?.lutCheck ?? {until:-Infinity}};
    const {check} = entry;
    if (baked) baked.lutCheck = check;
    const now = performance.now();
    this.luts.delete(url);
    this.luts.set(url,entry);
    if (recheck && now < check.until && check.failure) throw check.failure.error;
    if ((!recheck || now < check.until) && (entry.table || (baked && !check.failure))) {
      return entry.table && {table:entry.table,intensity:lut.intensity};
    }
    // A baked raster needs only a verification of the saved bytes, even if its table was evicted.
    const range = baked || Boolean(entry.table);
    try {
      const response = await fetch(url, {signal:this.abort.signal,...(range?{headers:{Range:'bytes=0-0'}}:{})});
      if (!response.ok) {
        await response.body?.cancel();
        throw previewResourceError('適用したLUTを読み込めません', response.status, 'asset', url);
      }
      if (range && response.status===206) await response.arrayBuffer();
      else entry.table = parseCube(await response.text());
      check.until = now+LUT_RECHECK_MS;
      check.failure = undefined;
      return entry.table && {table:entry.table,intensity:lut.intensity};
    } catch (error) {
      if (!recheck && this.luts.get(url)===entry) this.luts.delete(url);
      entry.table = undefined;
      check.until = now+LUT_RECHECK_MS;
      check.failure = {error};
      throw error;
    }
  }

  private async gradedStill(clip: SequenceClip, src: string, bypass: boolean, active: Set<string>, activeLuts: Set<string>, isCurrent: () => boolean) {
    const grade = stillColorGrade(clip.visual);
    let lut = bypass || !clip.visual?.lut?.intensity ? undefined : clip.visual.lut;
    const requestedKey = stillColorKey(clip,src,lut);
    let table: Awaited<ReturnType<NativeSceneRenderer['clipLut']>>;
    let unavailable = false;
    try {
      if (lut) {
        const baked = this.gradedStills.get(requestedKey);
        if (baked && !this.options.previewLutRecovery) activeLuts.add(this.assetUrl(lut.assetId));
        else table = await this.clipLut(lut,activeLuts,this.options.previewLutRecovery,baked);
      }
    }
    catch (error) {
      this.abort.signal.throwIfAborted();
      if (!this.options.previewLutRecovery) throw error;
      lut = undefined;
      unavailable = true;
    }
    if (!isCurrent() || (isIdentityColorGrade(grade) && !lut)) return {url:src,unavailable};
    const key = unavailable ? stillColorKey(clip,src,undefined) : requestedKey;
    const cached = this.gradedStills.get(key);
    if (cached) {
      active.add(key);
      this.gradedStills.delete(key);
      this.gradedStills.set(key,cached);
      return {url:cached.url,unavailable};
    }
    const image = new Image();
    const cancelDecode = () => image.removeAttribute('src');
    this.abort.signal.addEventListener('abort',cancelDecode,{once:true});
    try { image.src=src; await image.decode(); }
    finally { this.abort.signal.removeEventListener('abort',cancelDecode); }
    this.abort.signal.throwIfAborted();
    if (!isCurrent()) return {url:src,unavailable};
    const { naturalWidth, naturalHeight } = image;
    const limit = this.gpu.maxStillDimension;
    const longestSide = Math.max(naturalWidth, naturalHeight);
    // Only downsample oversized sources. Cap the fallback raster at 16 megapixels.
    const scale = longestSide <= limit ? 1
      : Math.min(limit / longestSide, Math.sqrt(16_777_216 / (naturalWidth * naturalHeight)));
    let source: HTMLImageElement | HTMLCanvasElement = image;
    const w = Math.max(1, Math.round(naturalWidth * scale)), h = Math.max(1, Math.round(naturalHeight * scale));
    if (scale < 1) {
      source = document.createElement('canvas');
      source.width = w;
      source.height = h;
      const ctx = source.getContext('2d');
      if (!ctx) throw Error('静止画の縮小に必要な描画領域を用意できません');
      ctx.drawImage(image, 0, 0, w, h);
    }
    const { width, height } = this.scratch;
    try {
      this.scratch.width = w;
      this.scratch.height = h;
      this.gpu.render([{ id: clip.id, source, x: 0, y: 0, width: w, height: h, grade, lut: table }], [0, 0, 0], 0);
      this.stillColorBakes++;
      let blob;
      if (scale < 1) {
        // Keep the original intrinsic dimensions for object-fit and custom image components.
        const data = this.scratch.toDataURL('image/png');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${naturalWidth}" height="${naturalHeight}"><image width="100%" height="100%" preserveAspectRatio="none" href="${data}"/></svg>`;
        blob = new Blob([svg],{type:'image/svg+xml'});
      } else blob = await pngBlob(this.scratch);
      this.abort.signal.throwIfAborted();
      if (!isCurrent()) return {url:src,unavailable};
      const url = URL.createObjectURL(blob), bytes = w*h*4+blob.size;
      this.gradedStills.set(key,{url,bytes,lutCheck:lut ? this.luts.get(this.assetUrl(lut.assetId))?.check : undefined});
      active.add(key);
      this.stillColorBytes += bytes;
      return {url,unavailable};
    } finally {
      if (isCurrent() && !this.disposed) {
        this.scratch.width = width;
        this.scratch.height = height;
      }
    }
  }

  private evictStill(key: string, raster: StillRaster) {
    this.gradedStills.delete(key);
    this.stillColorBytes -= raster.bytes;
    URL.revokeObjectURL(raster.url);
  }

  private finishStills(doc: SequenceDocument, mounted?: Set<string>) {
    if (mounted) {
      this.mountedStillKeys = mounted;
      if (this.stillDocument !== doc) {
        this.stillDocument = doc;
        if (this.gradedStills.size) {
          const needed = new Set<string>();
          for (const clip of doc.clips) {
            if (clip.content.kind!=='image' || !usesStillColorPipeline(clip)) continue;
            const src = this.assetUrl(clip.content.assetId), lut = clip.visual?.lut;
            if (!isIdentityColorGrade(stillColorGrade(clip.visual))) needed.add(stillColorKey(clip,src,undefined));
            if (lut?.intensity) needed.add(stillColorKey(clip,src,lut));
          }
          for (const [key,raster] of this.gradedStills) if (!mounted.has(key) && !needed.has(key)) this.evictStill(key,raster);
        }
      }
    }
    let bytes = this.stillColorBytes, entries = this.gradedStills.size;
    for (const key of this.mountedStillKeys) {
      bytes -= this.gradedStills.get(key)!.bytes;
      entries--;
    }
    for (const [key,raster] of this.gradedStills) {
      if (bytes<=STILL_COLOR_BYTES && entries<=STILL_COLOR_ENTRIES) break;
      if (this.mountedStillKeys.has(key)) continue;
      this.evictStill(key,raster);
      bytes -= raster.bytes;
      entries--;
    }
  }

  private clearStills() {
    for (const {url} of this.gradedStills.values()) URL.revokeObjectURL(url);
    this.gradedStills.clear();
    this.mountedStillKeys.clear();
    this.stillColorBytes = 0;
    this.stillDocument = undefined;
    this.luts.clear();
  }
  private async frame(plan:ScenePlan, visual: PlannedVisual): Promise<AcquiredFrame> {
    const document=plan.document;
    const content = visual.clip.content; if (content.kind !== 'video') throw new Error('映像クリップが必要です');
    const asset = this.asset(document, content.assetId), key = videoSourceKey(asset, content.streamIndex);
    let decoder = this.decoders.get(key);
    if (!decoder) {
      const index = asset.streams.filter(s => s.kind === 'video').findIndex(s => s.index === content.streamIndex);
      const originalUrl=this.assetUrl(asset.id);
      // Export/legacy URLs keep their original source. Only native preview opts in.
      const url=originalUrl.startsWith('/api/sequence/asset?')?originalUrl+'&preview=1':originalUrl;
      const retention = this.sources.retention;
      const opening: Promise<Mp4FrameSource> = httpByteSource(url, this.abort.signal)
        .then(bytes => retention ? Mp4FrameSource.open(bytes, index, retention) : Mp4FrameSource.open(bytes, index))
        .then(source => {
          nativeDecodeStats.sourcesOpened++;
          if (this.decoders.get(key) === opening && !this.disposed) this.opened.set(key, source);
          return source;
        });
      decoder = opening; this.decoders.set(key, decoder);
    }
    return (await decoder).acquire(visual.sourceTime!, content.endBehavior === 'hold', plan.videoSourceWindow(visual.clip.id), content.direction === 'reverse');
  }
  render(plan: ScenePlan, frame: number, bypassLut = false, isCurrent: () => boolean = () => true, rasterScale: PlaybackRasterScale = 1): Promise<void> {
    if(isCurrent())this.measurement=null;
    const generation = this.renderGeneration, current = () => generation===this.renderGeneration && isCurrent();
    const task = this.queue.then(() => current() ? this.draw(plan, frame, bypassLut, current, rasterScale) : undefined); this.queue = task.catch(() => undefined); return task;
  }
  private async draw(plan: ScenePlan, frame: number, bypassLut: boolean, isCurrent: () => boolean, rasterScale: PlaybackRasterScale): Promise<void> {
    if (this.disposed) throw new Error('プレビューは閉じられています');
    const generation = this.renderGeneration;
    this.samples = [];
    const marks: Record<string, number> = {}; let mark = performance.now();
    const bakesBefore = this.stillColorBakes;
    const lap = (name: string) => { const now = performance.now(); marks[name] = now - mark; mark = now; };
    const doc = plan.document, planned = plan.frame(frame), { width, height } = doc.resolution;
    const visible = this.options.layers === 'graphics' ? graphicsOnlyScene(planned, this.options.includeSubtitles !== false) : planned;
    const matteSources=this.options.layers!=='graphics'&&visible.visuals.some(item=>item.clip.visual?.trackMatte)
      ?new Set(visible.visuals.flatMap(item=>item.clip.visual?.trackMatte?[item.clip.visual.trackMatte.trackId]:[])):undefined;
    const scene=matteSources?{...visible,visuals:visible.visuals.filter(({clip})=>
      !matteSources.has(clip.trackId)||isTrackMatteSource(clip,!!doc.rendering?.imageComponentAssetId))}:visible;
    // The monitor keeps document coordinates even when playback uses fewer video pixels.
    const raster = playbackRasterSize(width, height, rasterScale);
    const rasterX = raster.width / width, rasterY = raster.height / height;
    if (this.scratch.width !== raster.width) this.scratch.width = raster.width;
    if (this.scratch.height !== raster.height) this.scratch.height = raster.height;
    if (this.errorRevision !== doc.revision) { this.drawingError = undefined; this.errorRevision = doc.revision; }
    else if(this.drawingError){this.drawingError=undefined;this.boundaryGeneration++;}
    this.container.style.width = `${width}px`; this.container.style.height = `${height}px`;
    const renderConfig = doc.rendering;
    const InsertImage: InsertImageComponent | undefined = renderConfig?.imageComponentAssetId ? pickInsertImageExport(await this.bundle(renderConfig.imageComponentAssetId)) : undefined;
    const acquired: AcquiredFrame[] = [], nodes: ReactNode[] = [], used = new Set<string>(),videos:RenderedVideoGeometry[]=[];
    const legacyTextIds = new Set<string>(),visibleImageMasks=new Set<string>();
    const activeStills = new Set<string>(), activeLuts = new Set<string>();
    let mountedStills: Set<string> | undefined, stillLutUnavailable = false;
    try {
      const videoVisuals = scene.visuals.filter(visual => visual.clip.content.kind === 'video');
      const videoFrames = new Map<string, AcquiredFrame>();
      const failures: Array<{ index: number; error: unknown }> = [];
      let nextVideo = 0;
      const acquireNext = async () => {
        while (!failures.length && !this.disposed && isCurrent()) {
          const index = nextVideo++, visual = videoVisuals[index];
          if (!visual) return;
          try {
            const decoded = await this.frame(plan, visual);
            acquired.push(decoded); videoFrames.set(visual.clip.id, decoded);
          } catch (error) { failures.push({ index, error }); }
        }
      };
      // Independent sources may decode together. Always await both workers so
      // late frames are owned before the common finally closes them on failure.
      // Bound the work even when a document has many simultaneous video layers.
      this.options.onDrawStage?.('decode');
      await Promise.all(Array.from({ length: Math.min(2, videoVisuals.length) }, acquireNext));
      lap('decodeMs');
      if (failures.length) throw failures.sort((a, b) => a.index - b.index)[0]!.error;
      this.options.onDrawStage?.('compose');
      if (this.disposed) throw new Error('プレビューは閉じられています');
      if (!isCurrent()) return;
      this.samples = videoVisuals.flatMap(visual => {
        const decoded = videoFrames.get(visual.clip.id), content = visual.clip.content;
        return decoded && content.kind === 'video' ? [{ clip: visual.clip.id, source: videoSourceKey(this.asset(doc, content.assetId), content.streamIndex),
          sample: decoded.identity.sample, pts: structuredClone(decoded.identity.pts) }] : [];
      });
      const frameConfig={width,height,fps:timeNumber(doc.fps)};
      for (const visual of scene.visuals) {
        const { clip, effectFrame, effectDuration, transform } = visual, content = clip.content;
        if (used.has(clip.id)) continue;
        if(content.kind==='shape'&&content.adjustment){
          const {brightness,saturation,blur}=content.adjustment;
          if(nodes.length&&(brightness!==100||saturation!==100||blur!==0)){
            const below=nodes.slice();
            nodes.splice(0,nodes.length,<div key={clip.id} data-native-adjustment={clip.id}
              style={{...fill,filter:`brightness(${brightness}%) saturate(${saturation}%) blur(${blur}px)`}}>{below}</div>);
          }
          continue;
        }
        let node: ReactNode;
        if (content.kind === 'video') {
          const transition = scene.transitions.find(t => t.transition.outClipId === clip.id && t.transition.inClipId);
          const incoming = transition && scene.visuals.find(v => v.clip.id === transition.transition.inClipId);
          const members = incoming ? [visual, incoming] : [visual];
          // The fast path keeps the original transition surface. Different modes need
          // separate layers so each member can blend with the content below its own pixels.
          const separate = !!incoming && (
            (clip.visual?.blendMode ?? 'normal') !== (incoming.clip.visual?.blendMode ?? 'normal') ||
            !!(matteSources && (clip.visual?.trackMatte || incoming.clip.visual?.trackMatte)));
          const surfaces = (separate ? members : [visual]).map(owner => {
            let canvas = this.buffers.get(owner.clip.id);
            if (!canvas) { canvas = document.createElement('canvas'); this.buffers.set(owner.clip.id, canvas); }
            canvas.width = raster.width; canvas.height = raster.height;
            const context = canvas.getContext('2d'); if (!context) throw new Error('映像の表示面を作れません');
            if (rasterScale !== 1) context.scale(rasterX, rasterY);
            return {owner,canvas,context};
          });
          for (const [index, member] of members.entries()) {
            const {context}=surfaces[separate ? index : 0]!;
            const media = member.clip.content; if (media.kind !== 'video') throw new Error('映像以外の転換にはまだ対応していません');
            used.add(member.clip.id);
            const decoded = videoFrames.get(member.clip.id);
            if (!decoded) throw new Error('描画する映像フレームがありません');
            const stream = this.asset(doc, media.assetId).streams.find(s => s.index === media.streamIndex)!;
            const angle = -(stream.rotation ?? 0);
            const fittedSize=fitDecodedVideo(decoded.frame,stream.sampleAspectRatio?timeNumber(stream.sampleAspectRatio):1,angle,doc.resolution,member.clip.visual?.frameFill);
            const w = fittedSize.width * member.transform.scale, h = fittedSize.height * member.transform.scale;
            videos.push({clipId:member.clip.id,source:{displayWidth:decoded.frame.displayWidth,displayHeight:decoded.frame.displayHeight,sampleAspectRatio:stream.sampleAspectRatio?timeNumber(stream.sampleAspectRatio):1,rotation:stream.rotation??0},
              fittedSize,transform:{...member.transform},
              bounds:{x:(width-w)/2+member.transform.x*width/2,y:(height-h)/2+member.transform.y*height/2,width:w,height:h,rotation:angle+member.transform.rotation},
              transition:scene.transitions.some(item=>item.transition.outClipId===member.clip.id||item.transition.inClipId===member.clip.id),
              animated:[member.clip.visual?.enter,member.clip.visual?.exit].some(item=>item&&item.kind!=='none')});
            const lut = bypassLut || !member.clip.visual?.lut ? undefined : await this.clipLut(member.clip.visual.lut,activeLuts);
            this.gpu.render([{ id: member.clip.id, source: decoded.frame, x: ((width - w) / 2 + member.transform.x * width / 2) * rasterX,
              y: ((height - h) / 2 + member.transform.y * height / 2) * rasterY, width: w * rasterX, height: h * rasterY,
              rotation: angle + member.transform.rotation, flipH: member.transform.flipH, flipV: member.transform.flipV,
              opacity: member.transform.opacity, crop: member.clip.visual?.crop, mask:member.clip.visual?.mask, maskFeatherScale:rasterY,
              maskInverted:isMaskInverted(member.clip.visual),extraMasks:activeVisualMasks(member.clip.visual).slice(1),
              grade: member.clip.visual?.colorGrade, chromaKey:member.clip.visual?.chromaKey, lut }], [0, 0, 0], 0);
            context.save();
            if (transition && incoming) {
              const p = transition.progress, kind = transition.transition.kind;
              if (kind === 'crossfade') { context.globalCompositeOperation = 'lighter'; context.globalAlpha = index ? p : 1 - p; }
              else if (kind.startsWith('slide')) {
                const direction = kind.slice(5).toLowerCase(), sign = direction === 'right' || direction === 'down' ? -1 : 1;
                const displacement = (index ? 1 - p : -p) * sign;
                context.translate(direction === 'left' || direction === 'right' ? displacement * width : 0,
                  direction === 'up' || direction === 'down' ? displacement * height : 0);
              } else if (kind.startsWith('wipe') && index) {
                const direction = kind.slice(4).toLowerCase(); context.beginPath();
                if (direction === 'left') context.rect(width * (1 - p), 0, width * p, height);
                else if (direction === 'right') context.rect(0, 0, width * p, height);
                else if (direction === 'up') context.rect(0, height * (1 - p), width, height * p);
                else context.rect(0, 0, width, height * p);
                context.clip();
              }
            }
            context.drawImage(this.scratch, 0, 0, width, height); context.restore();
          }
          const colorFade = scene.transitions.find(t => t.transition.outClipId === clip.id && !t.transition.inClipId);
          if (colorFade) {
            const {context}=surfaces[0]!;
            context.save(); context.fillStyle = colorFade.transition.kind === 'fadeWhite' ? '#ffffff' : '#000000';
            context.globalAlpha = colorFade.transition.edge === 'in' ? 1 - colorFade.progress : colorFade.progress;
            context.fillRect(0, 0, width, height); context.restore();
          }
          const animation = clip.visual?.enter || clip.visual?.exit
            ? animStyleAt(effectFrame, effectDuration, clip.visual.enter ?? DEFAULT_FADE, clip.visual.exit ?? DEFAULT_FADE) : { opacity: 1, transform: '' };
          for (const {owner,canvas} of surfaces) {
            const blur=owner.clip.visual?.look?.blur;
            const picture=<canvas width={raster.width} height={raster.height} style={{...fill,...animation,...(blur?{filter:`blur(${blur}px)`}:{})}} ref={target=>{
              const ctx=target?.getContext('2d');
              if (ctx) { ctx.clearRect(0,0,raster.width,raster.height); ctx.drawImage(canvas,0,0); }
            }}/>;
            nodes.push(clipLayer(owner,frameConfig,picture,undefined,matteSources));
          }
          continue;
        } else if (content.kind === 'telop') {
          const appearance = activeTextAppearance(content),componentId=textComponentId(doc,content);
          const Text: TelopComponent | undefined = appearance ? ({ segment }) => <NativeText segment={segment as TelopSegment} appearance={appearance} />
            : componentId?pickTelopExport(await this.bundle(componentId)):undefined;
          if (!Text) throw new Error('字幕の描画部品がありません');
          if (!appearance && componentId && this.asset(doc, componentId).textStyleCatalog?.source !== 'builtin') legacyTextIds.add(clip.id);
          node = <CaptureTelopLayer Telop={Text} telops={[{ ...ownRealmValue(content.data), id: content.legacyId ?? 1, startFrame: 0, endFrame: effectDuration }]} />;
        } else if (content.kind === 'title') {
          node = <CaptureTitleLayer titles={[{ ...ownRealmValue(content.data), id: content.legacyId ?? 1, startFrame: 0, endFrame: effectDuration }]} titleStyle={ownRealmValue(content.style)} animate={titleGeometryIssue(clip.visual)==='inner-animation'} measureTitleBox />;
        } else if (content.kind === 'shape') node = <NativeShape visual={visual} width={width} height={height} />;
        else if (content.kind === 'scene-fade') node = <div style={{ ...fill, background: content.color, opacity: transform.opacity }} />;
        else if (content.kind === 'image') {
          const src = this.assetUrl(content.assetId);
          const still = usesStillColorPipeline(clip) ? await this.gradedStill(clip,src,bypassLut,activeStills,activeLuts,isCurrent) : undefined;
          stillLutUnavailable ||= still?.unavailable===true;
          const imageUrl = still?.url ?? src;
          node = InsertImage && !clip.visual?.frameFill ? <InsertImage segment={{ id: content.legacyId ?? 1, startFrame: 0, endFrame: effectDuration, file: this.asset(doc, content.assetId).name, imageUrl,
            type: content.style ?? 'plain', position: { x: transform.x, y: transform.y }, scale: transform.scale,
            opacity: transform.opacity, rotation: transform.rotation, enter: ownRealmValue(clip.visual?.enter), exit: ownRealmValue(clip.visual?.exit) }} />
            : <NativeImage visual={visual} src={imageUrl} gradeInSource={usesStillColorPipeline(clip)}/>;
        }
        if(content.kind==='telop'||content.kind==='title'||content.kind==='shape') {
          assertRenderableGraphicPosition(transform,{width,height});
          const explicit=clip.visual?.enter||clip.visual?.exit;
          const animation=explicit?animStyleAt(effectFrame,effectDuration,clip.visual?.enter??{kind:'none',frames:0},clip.visual?.exit??{kind:'none',frames:0}):undefined;
          node=<div data-native-placement style={{...fill,opacity:transform.opacity,transform:`translate(${transform.x*50}%, ${transform.y*50}%) rotate(${transform.rotation}deg) scale(${transform.scale*(transform.flipH?-1:1)}, ${transform.scale*(transform.flipV?-1:1)})`}}>
            {animation?<div data-native-animation style={{...fill,...animation}}>{node}</div>:node}
          </div>;
        }
        const [mask,...extraMasks]=content.kind==='image'?activeVisualMasks(clip.visual):[];
        let maskStyle:React.CSSProperties|undefined;
        const inverted=isMaskInverted(clip.visual);
        if(mask&&(mask.feather||inverted||extraMasks.length)){
          visibleImageMasks.add(clip.id);
          let cached=this.imageMasks.get(clip.id);
          const extras=clip.visual?.extraMasks;
          if(!cached||cached.mask!==mask||cached.extras!==extras||cached.inverted!==inverted||cached.width!==raster.width||cached.height!==raster.height||cached.scale!==rasterY){
            const style=await featheredMaskStyle(this.gpu,mask,rasterY,inverted,extraMasks);
            cached={mask,extras,inverted,width:raster.width,height:raster.height,scale:rasterY,style};
            if(!this.disposed)this.imageMasks.set(clip.id,cached);
          }
          maskStyle=cached.style;
        }else if(mask)maskStyle=shapeMaskStyle(mask);
        nodes.push(clipLayer(visual,frameConfig,node,maskStyle,matteSources));
      }
      if (this.disposed) throw new Error('プレビューは閉じられています');
      if (!isCurrent()) return;
      for(const id of this.imageMasks.keys())if(!visibleImageMasks.has(id))this.imageMasks.delete(id);
      setStaticFileResolver(name => {
        const key = decodeURIComponent(name).replace(/^\/+/, ''), asset = renderConfig?.staticFiles?.[key];
        if (!asset) throw new Error(`保存されていない部品素材です: ${key}`);
        return this.assetUrl(asset);
      });
      this.restoreCaptionFonts(); this.restoreCaptionFonts = () => {};
      lap('composeMs');
      const tree = this.options.freshTree ? `:${this.draws++}` : '';
      flushSync(() => this.root.render(<DrawingBoundary key={`${doc.revision}:${this.boundaryGeneration}${tree}`} failed={error => { this.drawingError = error; }}>
        <style>{'* { box-sizing: border-box; }'}</style>
        <div style={{ ...fill, background: this.options.layers === 'graphics' ? 'transparent' : doc.background, overflow: 'hidden' }}>{nodes}</div>
      </DrawingBoundary>));
      mountedStills = activeStills;
      if (this.drawingError) throw this.drawingError;
      lap('reactMs');
      const fontCleanups = Array.from(this.drawingRoot.querySelectorAll('[data-native-clip]'))
        .filter(element => legacyTextIds.has(element.getAttribute('data-native-clip')!)).map(applyLegacyCaptionFont);
      // 総称フォント（sans-serif 等）は Chromium のプロセスごとに別の OS フォントへ解決されるので、同梱の具体名へ固定してから
      // fonts.ready を待つ（並列書き出しでワーカーごとに字の太さが変わらないように。プレビューも同じ字形になる）。
      fontCleanups.push(pinGenericFonts(this.drawingRoot));
      this.restoreCaptionFonts = () => fontCleanups.forEach(cleanup => cleanup());
      await document.fonts.ready;
      await Promise.all(Array.from(this.drawingRoot.querySelectorAll('img')).map(async img => {
        try { await img.decode(); }
        catch (error) {
          // Image.decode does not expose HTTP status. Probe only a failed legacy
          // resource, never external component URLs or successful image loads.
          const url = new URL(img.currentSrc || img.src, location.href);
          if (url.origin === location.origin && url.pathname === '/api/legacy-preview/asset') {
            const response = await fetch(url.href, { headers: { Range: 'bytes=0-0' }, signal: this.abort.signal });
            await response.body?.cancel();
            if (!response.ok) throw previewResourceError('画像素材を読み込めません', response.status, 'asset', url.href);
          }
          throw error;
        }
      }));
      const runtimeMatteSkipped=matteSources&&isCurrent()&&await applyTrackMattes(this.drawingRoot,scene.visuals,
        {width,height},raster,!!InsertImage,()=>!this.disposed&&isCurrent());
      const trackMatteSkipped=runtimeMatteSkipped||visible.visuals.length!==scene.visuals.length;
      lap('assetsMs');
      if(!isCurrent())return;
      const images:RenderedVideoGeometry[]=[];
      for(const img of this.drawingRoot.querySelectorAll<HTMLImageElement>('img[data-native-plain-image]')){
        const visual=scene.visuals.find(item=>item.clip.id===img.dataset.nativePlainImage);
        if(!visual||visual.clip.content.kind!=='image'||(visual.clip.content.style??'plain')!=='plain')continue;
        const style=getComputedStyle(img),transform=visual.transform;
        const fittedSize=fitDecodedImage({width:img.naturalWidth,height:img.naturalHeight},
          {width:parseFloat(style.width),height:parseFloat(style.height)},transform.scale,visual.clip.visual?.frameFill);
        const w=fittedSize.width*transform.scale,h=fittedSize.height*transform.scale;
        images.push({clipId:visual.clip.id,source:{displayWidth:img.naturalWidth,displayHeight:img.naturalHeight,sampleAspectRatio:1,rotation:0},
          fittedSize,transform:{...transform},bounds:{x:(width-w)/2+transform.x*width/2,y:(height-h)/2+transform.y*height/2,width:w,height:h,rotation:transform.rotation},
          transition:scene.transitions.some(item=>item.transition.outClipId===visual.clip.id||item.transition.inClipId===visual.clip.id),
          animated:[visual.clip.visual?.enter,visual.clip.visual?.exit].some(item=>item&&item.kind!=='none')});
      }
      const elements:RenderedVideoGeometry[]=[],rootBounds=this.mount.getBoundingClientRect();
      for(const container of this.drawingRoot.querySelectorAll<HTMLElement>('[data-native-clip]')){
        const visual=scene.visuals.find(item=>item.clip.id===container.dataset.nativeClip);
        if(!visual)continue;
        const content=visual.clip.content,transform=visual.transform;
        const animated=[visual.clip.visual?.enter,visual.clip.visual?.exit].some(item=>item&&item.kind!=='none');
        let localBounds:LocalVisualBounds|undefined;
        if(content.kind==='telop'&&!textGeometryIssue(content)&&!animated){
          const text=container.querySelector<HTMLElement>('[data-native-text-box]');
          if(text){
            const box=text.getBoundingClientRect(),style=getComputedStyle(text);
            if(!measurableGraphicBox(box,rootBounds))continue;
            const inner=text.closest<HTMLElement>('[data-sme-kind="telop"]');
            if(!inner)continue;
            const cssTransform=getComputedStyle(inner).transform;
            const size=staticTextBorderSize({width:parseFloat(style.width),height:parseFloat(style.height)},
              new DOMMatrixReadOnly(cssTransform==='none'?undefined:cssTransform));
            if(!size||![rootBounds.width,rootBounds.height].every(value=>Number.isFinite(value)&&value>0))continue;
            // Preserve static inner translation/scale in the local content box.
            // Only the outer placement is removed from the measured center.
            localBounds=unplaceBorderBox({x:(box.x+box.width/2-rootBounds.x)*width/rootBounds.width,
              y:(box.y+box.height/2-rootBounds.y)*height/rootBounds.height},
              size,{width,height},transform);
            // 縁取り・影・傾きは帯の外へはみ出すので選択枠にも含める（描画と同じ関数で求める）。
            const appearance=activeTextAppearance(content);
            if(localBounds&&appearance){
              const unscaled={width:parseFloat(style.width),height:parseFloat(style.height)},factor=size.width/unscaled.width,insets=textInkInsets(appearance,unscaled);
              localBounds=expandBounds(localBounds,{top:insets.top*factor,right:insets.right*factor,bottom:insets.bottom*factor,left:insets.left*factor});
            }
          }
        }else if(content.kind==='title'&&!titleGeometryIssue(visual.clip.visual)){
          // Measure the background band's border box, not the skewed text or
          // its shadow. Top/left and padding are already in its actual center.
          const title=container.querySelector<HTMLElement>('[data-native-title-box]');
          if(title){
            const box=title.getBoundingClientRect(),style=getComputedStyle(title);
            if(!measurableGraphicBox(box,rootBounds)||![rootBounds.width,rootBounds.height].every(value=>Number.isFinite(value)&&value>0))continue;
            // The renderer's shadow-root reset sets border-box, so computed
            // width/height already include the band's 8px/5px padding.
            localBounds=unplaceBorderBox({x:(box.x+box.width/2-rootBounds.x)*width/rootBounds.width,
              y:(box.y+box.height/2-rootBounds.y)*height/rootBounds.height},
              {width:parseFloat(style.width),height:parseFloat(style.height)},{width,height},transform);
          }
        }else if(content.kind==='shape'&&(content.data.kind==='rect'||content.data.kind==='ellipse'||content.data.kind==='triangle')){
          const shape=container.querySelector<SVGGraphicsElement>('[data-native-shape-box]');
          if(shape){
            if(!measurableGraphicBox(shape.getBoundingClientRect(),rootBounds))continue;
            const box=shape.getBBox(),stroke=parseFloat(getComputedStyle(shape).strokeWidth);
            // SVG getBBox excludes stroke. Round joins/ellipse extend by half its width.
            if(box.width>0&&box.height>0)localBounds={x:box.x-stroke/2,y:box.y-stroke/2,width:box.width+stroke,height:box.height+stroke};
          }
        }
        if(!localBounds)continue;
        const angle=transform.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
        const lx=(localBounds.x+localBounds.width/2-width/2)*transform.scale*(transform.flipH?-1:1);
        const ly=(localBounds.y+localBounds.height/2-height/2)*transform.scale*(transform.flipV?-1:1);
        const w=localBounds.width*transform.scale,h=localBounds.height*transform.scale;
        elements.push({clipId:visual.clip.id,source:{displayWidth:width,displayHeight:height,sampleAspectRatio:1,rotation:0},
          fittedSize:{width:localBounds.width,height:localBounds.height},localBounds,transform:{...transform},
          bounds:{x:width/2+transform.x*width/2+c*lx-s*ly-w/2,y:height/2+transform.y*height/2+s*lx+c*ly-h/2,width:w,height:h,rotation:transform.rotation},
          transition:scene.transitions.some(item=>item.transition.outClipId===visual.clip.id||item.transition.inClipId===visual.clip.id),
          animated});
      }
      this.renderedGeometry={documentId:doc.id,revision:doc.revision,frame,resolution:{width,height},videos,images,elements,
        ...(trackMatteSkipped?{trackMatteSkipped:true}:{}),...(stillLutUnavailable?{stillLutUnavailable:true}:{})};
      this.completedDraws++;
      this.measurement={geometry:this.renderedGeometry,visuals:scene.visuals,isCurrent,drawSerial:this.completedDraws};
      lap('measureMs'); marks.stillColorBakes = this.stillColorBakes - bakesBefore; this.lastTiming = marks;
      this.mount.dataset.nativeFrame = String(frame); this.mount.dataset.nativeRevision = String(doc.revision); this.mount.dataset.nativeLutBypass = String(bypassLut);
      for (const key of this.buffers.keys()) if (!used.has(key)) this.buffers.delete(key);
    } finally {
      if (!this.disposed && generation===this.renderGeneration) {
        this.finishStills(doc,mountedStills);
        // Evict only after all layers have claimed the LUTs they used in this frame.
        for (const url of this.luts.keys()) {
          if (this.luts.size<=LUT_CACHE_ENTRIES) break;
          if (!activeLuts.has(url)) this.luts.delete(url);
        }
      }
      marks.stillColorBytes = this.stillColorBytes;
      for (const decoded of acquired) decoded.frame.close();
      // Every acquire of this frame has settled and its clone is closed.
      this.releaseSources(plan, frame);
    }
  }
  /** Export only: dispose the sources sourcesToRelease names; a later request opens them again. */
  private releaseSources(plan: ScenePlan, frame: number): void {
    const release = this.sources.release;
    if (!release || this.disposed || !this.opened.size) return;
    if (this.uses?.plan !== plan) this.uses = { plan, spans: videoSourceUses(plan.document) };
    const open = [...this.opened].map(([key, source]) => ({ key, bytes: source.retainedBytes }));
    for (const { key, reason } of sourcesToRelease(frame, open, this.uses.spans, release.totalBytes)) {
      const source = this.opened.get(key)!;
      this.opened.delete(key); this.decoders.delete(key);
      source.dispose(); nativeDecodeStats.sourcesReleased[reason]++;
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.restoreCaptionFonts(); this.restoreCaptionFonts = () => {};
    this.disposed = true; this.abort.abort();
    this.measurement=null;this.renderedGeometry=null;this.lastTiming=null;
    for (const decoder of this.decoders.values()) void decoder.then(value => value.dispose(), () => undefined);
    this.opened.clear(); this.decoders.clear(); this.bundles.clear(); this.uses=undefined;
    this.clearStills(); this.gpu.dispose(); this.buffers.clear(); this.imageMasks.clear();
    this.scratch.width=0;this.scratch.height=0;
    queueMicrotask(() => { this.root.unmount(); this.mount.remove(); });
  }
  clear(): void {
    this.renderGeneration++;
    this.restoreCaptionFonts();this.restoreCaptionFonts=()=>{};
    this.measurement=null;this.renderedGeometry=null;
    flushSync(() => this.root.render(null)); delete this.mount.dataset.nativeFrame;
    this.clearStills(); this.gpu.releaseTextures();
    this.scratch.width=0;this.scratch.height=0;
  }
}
