import { coverObjectPosition } from '../../core/sequence/frameFill';
import type { TrackMatte } from '../../core/sequence/model';
import type { PlannedVisual } from '../../core/sequence/scenePlan';
import { isSaturationOnlyGray, isTrackMatteSource, luminanceToAlpha } from '../../core/sequence/trackMatte';
import {activeVisualMasks,isMaskInverted} from '../../core/sequence/visualMask';

interface Size { width: number; height: number }
type Primitive = HTMLCanvasElement | HTMLImageElement | SVGSVGElement;
type RasterContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
class UnsupportedTrackMatte extends Error {}
const unsupported = (name: string) => new UnsupportedTrackMatte(`「${name}」はマットとして描けません。映像・標準の画像・図形を使ってください。`);
const px = (value: string) => Number.parseFloat(value) || 0;
const imageFromUrl = async (url: string) => { const image = new Image(); image.src = url; await image.decode(); return image; };
function plane(size: Size) {
  const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(size.width, size.height);
  if (canvas instanceof HTMLCanvasElement) { canvas.width = size.width; canvas.height = size.height; }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('トラックマットの描画面を作れません');
  return { canvas, ctx };
}
async function svgImage(svg: SVGSVGElement, width: number, height: number): Promise<HTMLImageElement> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.removeAttribute('style');
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try { return await imageFromUrl(url); }
  finally { URL.revokeObjectURL(url); }
}
function findPrimitive(layer: HTMLElement, visual: PlannedVisual, legacyImage: boolean): Primitive {
  const { clip } = visual;
  if (!isTrackMatteSource(clip, legacyImage)) throw unsupported(clip.name);
  const element = clip.content.kind === 'video' ? layer.querySelector('canvas') :
    clip.content.kind === 'shape' ? layer.querySelector('svg') : layer.querySelector<HTMLImageElement>('img[data-native-plain-image]');
  if (!element) throw unsupported(clip.name);
  return element;
}

function canvasFilter(css: string, node: Element, primitive: Primitive, layer: HTMLElement, visual: PlannedVisual, rasterScale: number): string {
  if (!css.includes('url(')) return css;
  const look = visual.clip.visual?.look;
  if (node !== primitive || !(node instanceof HTMLImageElement) || !isSaturationOnlyGray(look?.grade)) {
    throw unsupported(visual.clip.name);
  }
  // NativeImage puts both the grade and optional blur in this local SVG filter.
  const id = layer.querySelector('svg filter')?.id;
  const url = /^url\((["']?)(.*?)\1\)$/.exec(css)?.[2];
  if (!id || (url !== `#${id}` && url !== `${node.ownerDocument.URL.split('#')[0]}#${id}`)) throw unsupported(visual.clip.name);
  return look?.blur ? `grayscale(1) blur(${look.blur * rasterScale}px)` : 'grayscale(1)';
}

/** Rasterize the known primitive from the shared renderer, including its composed placement and opacity. */
async function rasterLayer(visual: PlannedVisual, layer: HTMLElement, logical: Size, raster: Size, legacyImage: boolean) {
  const element = findPrimitive(layer, visual, legacyImage), { canvas, ctx } = plane(raster);
  const style = getComputedStyle(element), width = px(style.width), height = px(style.height);
  if (width <= 0 || height <= 0) return { canvas, ctx };
  const path: Element[] = [];
  for (let node: Element | null = element; node && node !== layer; node = node.parentElement) path.unshift(node);
  const filter: string[] = [];
  ctx.save();
  ctx.scale(raster.width / logical.width, raster.height / logical.height);
  const [mask,...extraMasks] = visual.clip.content.kind === 'image' ? activeVisualMasks(visual.clip.visual) : [];
  const inverted = isMaskInverted(visual.clip.visual);
  if (mask && !mask.feather && !inverted && !extraMasks.length) {
    const x = mask.x * logical.width, y = mask.y * logical.height, w = mask.width * logical.width, h = mask.height * logical.height;
    ctx.beginPath();
    if (mask.kind === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
    else ctx.rect(x, y, w, h);
    ctx.clip();
  }
  for (const node of path) {
    const computed = getComputedStyle(node);
    ctx.translate(px(computed.left), px(computed.top));
    const [ox = '0', oy = '0'] = computed.transformOrigin.split(' ');
    if (computed.transform !== 'none') {
      const transform = new DOMMatrix(computed.transform);
      if (!transform.is2D) throw unsupported(visual.clip.name);
      ctx.translate(px(ox), px(oy));
      ctx.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
      ctx.translate(-px(ox), -px(oy));
    }
    ctx.globalAlpha *= Number(computed.opacity);
    if (computed.filter !== 'none') filter.unshift(canvasFilter(computed.filter, node, element, layer, visual, raster.height / logical.height));
  }
  if (filter.length) {
    if (!('filter' in ctx)) throw unsupported(visual.clip.name);
    ctx.filter = filter.join(' ');
  }
  if (element instanceof HTMLImageElement) {
    const { naturalWidth, naturalHeight } = element;
    if (visual.clip.visual?.frameFill) {
      const fit = Math.max(width / naturalWidth, height / naturalHeight);
      const sw = width / fit, sh = height / fit;
      const position = coverObjectPosition(visual.transform);
      ctx.drawImage(element, (naturalWidth - sw) * position.x / 100, (naturalHeight - sh) * position.y / 100,
        sw, sh, 0, 0, width, height);
    } else {
      const fit = Math.min(width / naturalWidth, height / naturalHeight);
      const w = naturalWidth * fit, h = naturalHeight * fit;
      ctx.drawImage(element, (width - w) / 2, (height - h) / 2, w, h);
    }
  } else {
    const source = element instanceof SVGSVGElement ? await svgImage(element, width, height) : element;
    ctx.drawImage(source, 0, 0, width, height);
  }
  ctx.restore();
  if (mask && (mask.feather || inverted || extraMasks.length)) {
    const uri = /^url\(["']?(data:[^"')]+)["']?\)/.exec(layer.style.maskImage)?.[1];
    if (!uri) throw unsupported(visual.clip.name);
    applyAlpha(ctx, await imageFromUrl(uri), raster);
  }
  return { canvas, ctx };
}
function applyAlpha(ctx: RasterContext, source: CanvasImageSource, raster: Size): void {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(source, 0, 0, raster.width, raster.height);
  ctx.restore();
}

/** CSS の明るさマスクに渡す 8bit グレー画像。塗りの続く行は同じ値の個数だけ持たせる。 */
function maskBitmap(image: ImageData): string {
  const stride = Math.ceil(image.width / 4) * 4, rawSize = stride * image.height;
  const runs = new Uint8Array(rawSize + 4);
  let cursor = 0, compressed = true;
  for (let y = image.height - 1; y >= 0 && compressed; y--) {
    const from = y * image.width * 4 + 3, end = from + image.width * 4;
    for (let i = from; i < end;) {
      const value = image.data[i]!, next = Math.min(end, i + 255 * 4);
      let j = i + 4;
      while (j < next && image.data[j] === value) j += 4;
      runs[cursor++] = (j - i) / 4;
      runs[cursor++] = value;
      i = j;
      if (cursor >= rawSize) { compressed = false; break; }
    }
    runs[cursor++] = 0; runs[cursor++] = 0; // end of line
  }
  if (compressed) { runs[cursor++] = 0; runs[cursor++] = 1; } // end of bitmap
  const offset = 54 + 256 * 4, bytes = new Uint8Array(offset + (compressed ? cursor : rawSize)), view = new DataView(bytes.buffer);
  if (compressed) bytes.set(runs.subarray(0, cursor), offset);
  else for (let y = 0; y < image.height; y++) {
    let source = y * image.width * 4 + 3;
    const start = offset + y * stride;
    for (let dest = start; dest < start + image.width; dest++, source += 4) bytes[dest] = image.data[source]!;
  }
  view.setUint16(0, 0x4d42, true); // BMP file header
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, offset, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, image.width, true); view.setInt32(22, compressed ? image.height : -image.height, true);
  view.setUint16(26, 1, true); view.setUint16(28, 8, true);
  view.setUint32(30, compressed ? 1 : 0, true); // BI_RLE8 or BI_RGB
  view.setUint32(34, bytes.length - offset, true);
  for(let i=0;i<256;i++)view.setUint32(54+i*4,i*0x010101,true);
  const modern = bytes as Uint8Array & { toBase64?: () => string };
  const parts: string[] = [];
  if (!modern.toBase64) {
    for (let i = 0; i < bytes.length; i += 12_288) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12_288))));
  }
  return `data:image/bmp;base64,${modern.toBase64?.() ?? parts.join('')}`;
}

export async function applyTrackMattes(root: ShadowRoot, visuals: readonly PlannedVisual[], logical: Size, raster: Size,
  legacyImage: boolean, isCurrent: () => boolean): Promise<boolean> {
  const targets = visuals.filter(item => item.clip.visual?.trackMatte);
  if (!targets.length) return false;
  let skipped=false;
  const elements = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-native-clip]'), layer => [layer.dataset.nativeClip!, layer]));
  type Plane = ReturnType<typeof plane>;
  type Mask = Plane & { pixels?: ImageData };
  const trackPlanes = new Map<string, Promise<Plane>>(), masks = new Map<string, Promise<Mask>>();
  const sourceFor = (trackId: string): Promise<Plane> => {
    const cached = trackPlanes.get(trackId);
    if (cached) return cached;
    const work = (async () => {
      const { canvas, ctx } = plane(raster);
      for (const member of visuals) {
        if (member.clip.trackId !== trackId) continue;
        const layer = elements.get(member.clip.id);
        // The outgoing video node already contains both members of a combined transition.
        if (!layer && member.clip.content.kind === 'video') continue;
        if (!layer) continue;
        let source;
        try { source = await rasterLayer(member, layer, logical, raster, legacyImage); }
        catch(error) { if(error instanceof UnsupportedTrackMatte){skipped=true;continue;} throw error; }
        const upper = member.clip.visual?.trackMatte;
        if (upper) applyAlpha(source.ctx, (await maskFor(upper)).canvas, raster);
        ctx.drawImage(source.canvas, 0, 0);
      }
      return { canvas, ctx };
    })();
    trackPlanes.set(trackId, work);
    return work;
  };
  const maskFor = (matte: TrackMatte): Promise<Mask> => {
    const key = `${matte.trackId}:${matte.mode}`, cached = masks.get(key);
    if (cached) return cached;
    const work = sourceFor(matte.trackId).then(source => {
      if (matte.mode === 'alpha') return source;
      const pixels = source.ctx.getImageData(0, 0, raster.width, raster.height), result = plane(raster);
      luminanceToAlpha(pixels.data);
      result.ctx.putImageData(pixels, 0, 0);
      return { ...result, pixels };
    });
    masks.set(key, work);
    return work;
  };
  const urls = new Map<Mask, string>(), assignments: Array<{ layer: HTMLElement; url: string }> = [];
  for (const target of targets) {
    const layer = elements.get(target.clip.id);
    if (!layer) throw unsupported(target.clip.name);
    const mask = await maskFor(target.clip.visual!.trackMatte!);
    let url = urls.get(mask);
    if (!url) {
      url = maskBitmap(mask.pixels ?? mask.ctx.getImageData(0, 0, raster.width, raster.height));
      urls.set(mask, url);
      await imageFromUrl(url);
    }
    assignments.push({ layer, url });
  }
  if (isCurrent()) for (const { layer, url } of assignments) layer.style.setProperty('--native-track-matte', `url("${url}")`);
  return skipped;
}
