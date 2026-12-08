/** @vitest-environment jsdom */
import { Canvas, ImageData } from '@napi-rs/canvas';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_COLOR_GRADE } from '../../core/colorGrade';
import { DEFAULT_MAIN_LAYOUT } from '../../core/mainLayout';
import { fixture } from '../../core/sequence/fixtures';
import type { ClipVisual, SequenceClip, TrackMatte } from '../../core/sequence/model';
import { ScenePlan } from '../../core/sequence/scenePlan';
import { luminanceToAlpha, unsupportedMatteSources } from '../../core/sequence/trackMatte';
import { NativeSceneRenderer } from './sceneRenderer';

vi.mock('./compositor', () => ({ NativeCompositor: class { dispose() {} } }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const colors = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128, 0, 0, 0, 0]);

// jsdom has no image decoder or layout engine. Supply decoded pixels and the
// fixed dimensions of this untransformed scene. Skia does the actual drawing.
const stripSize = { width: 4, height: 1 };
function installCanvas(bitmap = new Canvas(4, 1), box = stripSize) {
  const ctx = bitmap.getContext('2d');
  if (bitmap.width === 4 && bitmap.height === 1) ctx.putImageData(new ImageData(colors, 4, 1), 0, 0);
  const prototype: typeof ctx = Object.getPrototypeOf(ctx);
  const drawImage = prototype.drawImage;
  const layers: Uint8ClampedArray[] = [];
  vi.spyOn(prototype, 'drawImage').mockImplementation(function (this: typeof ctx, source, ...args) {
    if (source instanceof HTMLImageElement) {
      source = bitmap;
      // Skia scales filter lengths with the current transform. Browser Canvas2D
      // uses bitmap pixels, irrespective of the playback transform.
      const scale = this.getTransform().a;
      if (scale !== 1) this.filter = this.filter.replace(/blur\(([\d.]+)px\)/g, (_, px) => `blur(${Number(px) / scale}px)`);
    }
    else if ('getContext' in source) layers.push(source.getContext('2d').getImageData(0, 0, 4, 1).data);
    drawImage.call(this, source, ...args);
  });
  vi.stubGlobal('OffscreenCanvas', Canvas);
  vi.stubGlobal('getComputedStyle', (element: HTMLElement) => ({
    width: box.width + 'px', height: box.height + 'px', top: '0px', left: '0px', transform: 'none', transformOrigin: '0px 0px',
    opacity: element.style.opacity || '1', filter: element.style.filter || 'none',
  }));
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(bitmap.width);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(bitmap.height);
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: async () => {} });
  return layers;
}

const visual = (fields: Partial<ClipVisual>): ClipVisual => ({ layout: DEFAULT_MAIN_LAYOUT, opacity: 1, keyframes: [], ...fields });
function matteScene(look: ClipVisual['look'], mode: TrackMatte['mode']) {
  const doc = fixture();
  doc.resolution = { width: 4, height: 1 };
  const image: SequenceClip = { ...doc.clips[0]!, id: 'matte', trackId: 'v2',
    content: { kind: 'image', assetId: 'still', style: 'plain' }, visual: visual({ look }) };
  doc.assets = [{ id: 'still', kind: 'image', name: 'still.png', file: 'public/still.png', fingerprint: 'test', streams: [] }];
  doc.clips = [{ ...image, id: 'target', trackId: 'v1', visual: visual({ trackMatte: { trackId: 'v2', mode } }) }, image];
  return doc;
}

async function renderMask(look: ClipVisual['look'], freshTree: boolean, mode: TrackMatte['mode'] = 'luma',
  options: { size?: typeof stripSize; rasterScale?: 1 | .5; image?: Partial<ClipVisual> } = {}) {
  const doc = matteScene(look, mode), host = document.createElement('div');
  doc.resolution = options.size ?? stripSize;
  Object.assign(doc.clips[1]!.visual!, options.image);
  const renderer = new NativeSceneRenderer(host, 'matte', () => '/still.png', {}, { freshTree });
  try {
    await renderer.render(new ScenePlan(doc), 0, false, () => true, options.rasterScale ?? 1);
    const target = host.firstElementChild!.shadowRoot!.querySelector<HTMLElement>('[data-native-clip="target"]')!;
    const url = target.style.getPropertyValue('--native-track-matte');
    const bmp = Buffer.from(/base64,([^"]+)/.exec(url)![1]!, 'base64');
    const data = bmp.subarray(bmp.readUInt32LE(10));
    const width = bmp.readInt32LE(18), height = Math.abs(bmp.readInt32LE(22));
    const pixels = Array<number>(width * height).fill(0);
    if (bmp.readUInt32LE(30) === 0) {
      const stride = Math.ceil(width / 4) * 4;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = data[y * stride + x]!;
    } else {
      let offset = (height - 1) * width;
      for (let i = 0; i < data.length; i += 2) {
        const count = data[i]!, value = data[i + 1]!;
        if (count) { pixels.fill(value, offset, offset + count); offset += count; }
        else if (value === 0) offset -= 2 * width;
        else break;
      }
    }
    return { pixels, skipped: !!renderer.geometry()?.trackMatteSkipped,
      unsupported: unsupportedMatteSources(doc, doc.clips[0]!, 'v2').map(c => c.id) };
  } finally { renderer.dispose(); }
}

it.each([false, true])('gray still mask pixels (freshTree=%s)', async freshTree => {
  const layers = installCanvas();
  const result = await renderMask({ grade: { ...DEFAULT_COLOR_GRADE, saturation: -100 } }, freshTree);
  const expected = colors.slice();
  luminanceToAlpha(expected);
  expect(result.pixels).toEqual([...expected.filter((_, i) => i % 4 === 3)]);
  expect(result.skipped).toBe(false);
  expect(result.unsupported).toEqual([]);
  expect(layers.some(data => data[0] === expected[3] && data[1] === data[0] && data[2] === data[0])).toBe(true);
});

it('reports and skips a still with an additional correction', async () => {
  installCanvas();
  const result = await renderMask({ grade: { ...DEFAULT_COLOR_GRADE, saturation: -100, brightness: 10 } }, false);
  expect(result).toEqual({ pixels: [0, 0, 0, 0], skipped: true, unsupported: ['matte'] });
});

it('preserves blur and alpha from the graded still', async () => {
  installCanvas();
  const plain = await renderMask({ blur: 1 }, false, 'alpha');
  const gray = await renderMask({ blur: 1, grade: { ...DEFAULT_COLOR_GRADE, saturation: -100 } }, false, 'alpha');
  expect(plain.pixels).not.toEqual([...colors.filter((_, i) => i % 4 === 3)]);
  expect(gray).toEqual(plain);
});

const gray = { ...DEFAULT_COLOR_GRADE, saturation: -100 };
it('crops a grayscale cover matte at the image object position', async () => {
  const bitmap = new Canvas(16, 8), ctx = bitmap.getContext('2d');
  ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 8, 8);
  ctx.fillStyle = 'white'; ctx.fillRect(8, 0, 8, 8);
  const size = { width: 8, height: 8 };
  installCanvas(bitmap, size);
  for (const [x, expected] of [[-1, 255], [1, 54]] as const) {
    const image = { frameFill: true as const, layout: { ...DEFAULT_MAIN_LAYOUT, position: { x, y: 0 } } };
    const result = await renderMask({ grade: gray }, false, 'luma', { size, image });
    expect(new Set(result.pixels)).toEqual(new Set([expected]));
  }
});

it('keeps the same grayscale blur edge at half-resolution playback', async () => {
  const size = { width: 128, height: 96 }, bitmap = new Canvas(size.width, size.height);
  const ctx = bitmap.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(64, 0, 64, 96);
  installCanvas(bitmap, size);
  const look = { grade: gray, blur: 10 };
  const full = await renderMask(look, true, 'alpha', { size });
  const half = await renderMask(look, false, 'alpha', { size, rasterScale: .5 });
  for (let x = 16; x <= 48; x++) {
    const average = (full.pixels[48 * 128 + 2*x]! + full.pixels[48 * 128 + 2*x+1]!) / 2;
    expect(Math.abs(half.pixels[24 * 64 + x]! - average)).toBeLessThanOrEqual(5);
  }
});
