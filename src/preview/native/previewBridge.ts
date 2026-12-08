import type { PlaybackRasterScale } from './playbackRaster';
import type { ScenePlan } from '../../core/sequence/scenePlan';
import type {RenderedSceneGeometry} from './renderGeometry';
import { PREVIEW_WEBGL2_UNAVAILABLE, previewFailure } from './previewError';
import type { LegacyMeasurementRequest, LegacyMeasurementDisplaySnapshot } from './legacyMeasurement';import type { PreviewHitRequest, PreviewHitDisplaySnapshot } from './hitMeasurement';

// The iframe sends serializable metadata. Restore Error identity in the parent
// realm so existing manipulation errors keep their actionable message.
function parentError(error: unknown): Error {
  const failure = previewFailure(error);
  return Object.assign(new Error(failure.message), failure);
}

/** Preview and export use the same page/viewport, isolated from editor DOM/CSS. */
export class NativePreviewBridge {
  private frame = document.createElement('iframe');
  private ready!: Promise<void>;
  private disposed = false;
  constructor(private readonly container: HTMLElement, private readonly projectId: string, private readonly legacyContext?: string,
    /** 'thumbnail' はサムネ、'slides' はスライドのキャンバス。素材を原本の経路（/api/thumbnail/asset・/api/slides/asset）から読む。 */
    private readonly assetSource?: 'thumbnail' | 'slides') {
    this.mount();
    if (!assetSource) {
      const initialFrame = this.frame;
      this.ready = this.ready.catch((error: unknown) => {
        if (this.disposed || this.frame !== initialFrame ||
            !(error instanceof Error) || error.message !== PREVIEW_WEBGL2_UNAVAILABLE) throw error;
        // Reuse the manual iframe reload once, without changing the editor's playback state.
        return this.reload();
      });
      void this.ready.catch(() => undefined);
    }
  }
  private mount(): void {
    this.frame = document.createElement('iframe');
    this.frame.dataset.nativePreview = 'true'; this.frame.title = '映像プレビュー'; this.frame.tabIndex = -1;
    this.frame.style.cssText = 'border:0;display:block;pointer-events:none';
    this.frame.src = `/native-render.html?${new URLSearchParams({ id: this.projectId, preview: '1', ...(this.legacyContext ? { legacyContext: this.legacyContext } : {}),
      ...(this.assetSource === 'thumbnail' ? { thumbnail: '1' } : this.assetSource === 'slides' ? { slides: '1' } : {}) })}`;
    this.container.appendChild(this.frame);
    const frame = this.frame;
    this.ready = new Promise((resolve, reject) => {
      const deadline = performance.now() + 30000;
      const check = () => {
        if (this.disposed || this.frame !== frame) { reject(new Error('プレビューは閉じられています')); return; }
        const view = frame.contentWindow;
        if (view?.harnessNativeError) { reject(parentError(view.harnessNativeFailure ?? new Error(view.harnessNativeError))); return; }
        if (view?.harnessNativeReady) { resolve(); return; }
        if (performance.now() > deadline) { reject(new Error('プレビューの起動がタイムアウトしました')); return; }
        setTimeout(check, 20);
      };
      check();
    });
    void this.ready.catch(() => undefined);
  }
  /** iframe を作り直す。フレームと再生状態の復元は呼び出し元（NativePreview）が行う。 */
  async reload():Promise<void>{
    if(this.disposed)throw new Error('プレビューは閉じられています');
    const old=this.frame;
    old.contentWindow?.harnessNativeDispose?.();old.remove();
    this.mount();
    await this.ready;
  }
  async render(plan: ScenePlan, frame: number, bypass: boolean, isCurrent: () => boolean, rasterScale?: PlaybackRasterScale): Promise<RenderedSceneGeometry|undefined> {
    await this.ready; if (!isCurrent() || this.disposed) return;
    const {width,height}=plan.document.resolution;
    this.frame.width=String(width);this.frame.height=String(height);this.container.style.width=`${width}px`;this.container.style.height=`${height}px`;
    let geometry: RenderedSceneGeometry | null;
    // 場面計画は親で検証済み・変更不可（凍結した文書を持つ）。iframe は同一オリジンなのでそのまま渡す（設計 §2-5）。
    try { geometry=await this.frame.contentWindow!.harnessNativePreviewPlan!(plan, frame, bypass, isCurrent, rasterScale); }
    catch (error) { throw parentError(error); }
    if (!isCurrent() || this.disposed) return;
    this.frame.dataset.nativeFrame=String(frame);this.frame.dataset.nativeRevision=String(plan.document.revision);this.frame.dataset.nativeLutBypass=String(bypass);
    return geometry??undefined;
  }
  measureLegacy(request:LegacyMeasurementRequest):LegacyMeasurementDisplaySnapshot|null {
    if(this.disposed)return null;
    try {
      const measured=this.frame.contentWindow?.harnessNativeMeasureLegacy?.(request);
      if(!measured)return null;
      const {left,top,width,height}=this.frame.getBoundingClientRect();
      return {...measured,viewport:{left,top,width,height}};
    }
    catch(error){throw parentError(error);}
  }
  measureHits(request:PreviewHitRequest):PreviewHitDisplaySnapshot|null {
    if(this.disposed)return null;
    try {
      const measured=this.frame.contentWindow?.harnessNativeMeasureHits?.(request);
      if(!measured)return null;
      const {left,top,width,height}=this.frame.getBoundingClientRect();
      return {...measured,viewport:{left,top,width,height}};
    }
    catch(error){throw parentError(error);}
  }
  /** 描画ページが描き終えた回数。描画ページが無い・閉じた時は null。 */
  drawSerial():number|null {
    if(this.disposed)return null;
    const read=this.frame.contentWindow?.harnessNativeDrawSerial;
    return read?read():null;
  }
  clear():void { this.frame.contentWindow?.harnessNativeClear?.();delete this.frame.dataset.nativeFrame; }
  dispose():void { this.disposed=true;this.frame.contentWindow?.harnessNativeDispose?.();this.frame.remove(); }
}
