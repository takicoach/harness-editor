import { expect, it, vi } from 'vitest';
import { exchangeBrowseMedia, exchangeRequestPath, exchangeWireConfig, missingApiMessage } from './projectExchangeWire';

vi.mock('./startupPart', async importOriginal => ({
  ...await importOriginal<typeof import('./startupPart')>(),
  packagedFile: () => ({ state: 'missing' }),
}));

it('部品なしの応答は中立名だけで、経路と検索値は共通側に渡す値のまま', () => {
  const formats = { xml: false, prproj: false };
  expect(exchangeWireConfig(formats, formats)).toEqual({ projectImport: formats, projectExport: formats });
  expect(exchangeRequestPath('/api/sequence/export/interchange/status')).toBe('/api/sequence/export/interchange/status');
  expect(exchangeBrowseMedia('interchange')).toBe('interchange');
  expect(missingApiMessage('/api/arbitrary-component')).toBe('API が見つかりません');
});
