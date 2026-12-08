import { chromium } from 'playwright-core';
import type { SequenceDocument } from '../../core/sequence/model';
import { serializeSequence } from '../../core/sequence/validate';
import { HttpError } from '../http';
import { resolveNativeChromiumBin } from '../resolveNativeChromium';
import { closeBrowser, openDrawingFrame } from './exportRunner';

let active = false;

export function activeSequenceStillCount(): number {
  return active ? 1 : 0;
}

export async function captureSequenceStill(origin: string, projectId: string, document: SequenceDocument,
  frame: number, bypass: boolean, requestSignal: AbortSignal): Promise<Buffer> {
  if (active) throw new HttpError(429, 'ほかのフレームを書き出しています。完了してからお試しください');
  active = true;
  try {
    return await captureStill(origin, projectId, document, frame, bypass, requestSignal);
  } finally {
    active = false;
  }
}

async function captureStill(origin: string, projectId: string, document: SequenceDocument,
  frame: number, bypass: boolean, requestSignal: AbortSignal): Promise<Buffer> {
  const bin = resolveNativeChromiumBin();
  if (!bin.ok) throw new HttpError(503, bin.message);
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(40000)]);
  signal.throwIfAborted();
  const browser = await chromium.launch({ executablePath: bin.bin, timeout: 10000 });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= closeBrowser(browser, 2000);
  const abort = () => { void close(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const src = origin + '/native-render.html?' + new URLSearchParams({ id:projectId, preview:'1', original:'1' });
    const { page, drawing } = await openDrawingFrame(browser, origin, src, document.resolution, 20000);
    await drawing.evaluate(async ({ sequence, frame, bypass }) => {
      const render = window.harnessNativePreviewFrame;
      if (!render) throw new Error('フレームの描画を準備できませんでした');
      window.document.body.style.transform = 'translateZ(0)';
      await render(sequence, frame, bypass, () => true);
    }, { sequence:serializeSequence(document), frame, bypass });
    signal.throwIfAborted();
    return await page.screenshot({type:'png'});
  } finally {
    signal.removeEventListener('abort', abort);
    await close();
  }
}
