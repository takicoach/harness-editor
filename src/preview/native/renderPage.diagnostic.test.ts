import { afterEach, expect, it, vi } from 'vitest';

const draw = vi.hoisted(() => ({ duringCompose: vi.fn() }));
vi.mock('./sceneRenderer', () => ({
  NativeSceneRenderer: class {
    constructor(_stage: unknown, _project: unknown, _asset: unknown, _sources: unknown,
      private options: { onDrawStage?: (stage: 'decode' | 'compose') => void }) {}
    async render() {
      this.options.onDrawStage?.('decode');
      this.options.onDrawStage?.('compose');
      draw.duringCompose();
    }
    geometry() { return null; }
  },
}));
vi.mock('../../core/sequence/scenePlan', () => ({ ScenePlan: class {} }));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

it('reports entry to composition before synchronous rendering can stop the page', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubGlobal('location', { search: '?id=sample&job=sample&diagnostic=1' });
  vi.stubGlobal('document', { getElementById: () => ({}) });
  vi.stubGlobal('window', {});
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ document: {} }) }));
  await import('./renderPage');
  await vi.waitFor(() => expect(window.harnessNativeReady).toBe(true));
  draw.duringCompose.mockImplementationOnce(() => {
    expect(info.mock.calls).toEqual([['[sme-export-stage] 11 decode'], ['[sme-export-stage] 11 compose']]);
    throw new Error('simulated synchronous stop');
  });
  await expect(window.harnessNativeFrame!(11)).rejects.toThrow('simulated synchronous stop');
});
