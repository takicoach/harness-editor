import { fileURLToPath } from 'node:url';
import { packagedFile, partHasFunctions, startPart } from './startupPart';

export interface ExchangeFormats {
  xml: boolean;
  prproj: boolean;
}

interface ExchangeWireExtension {
  path(path: string): string;
  media(value: string | null): string | null;
  config(imports: ExchangeFormats, exports: ExchangeFormats): Record<string, ExchangeFormats>;
  missingApiMessage(path: string): string;
  xmlPackaged: boolean;
  importUnavailable: string;
  exportUnavailable: string;
}

const local = (url: URL) => url.protocol === 'file:' ? fileURLToPath(url) : undefined;
const file = packagedFile(local(new URL('./projectExchangeParts/projectExchangeWire.paid.ts', import.meta.url)));
const extension = await startPart<{ default: ExchangeWireExtension }>(file, part =>
  partHasFunctions(part.default, 'path', 'media', 'config', 'missingApiMessage') && typeof part.default.xmlPackaged === 'boolean');
const wire = extension.state === 'ready' ? extension.module.default : undefined;

export const exchangeRequestPath = (path: string) => wire?.path(path) ?? path;
export const exchangeBrowseMedia = (value: string | null) => wire?.media(value) ?? value;
export const exchangeWireConfig = (imports: ExchangeFormats, exports: ExchangeFormats) => ({
  ...wire?.config(imports, exports),
  projectImport: imports,
  projectExport: exports,
});
export const exchangeXmlPackaged = wire?.xmlPackaged ?? false;
export const missingApiMessage = (path: string) => wire?.missingApiMessage(path) ?? 'API が見つかりません';
export const exchangeImportUnavailable = wire?.importUnavailable ?? 'この版ではプロジェクトの読み込みは使えません';
export const exchangeExportUnavailable = wire?.exportUnavailable ?? 'プロジェクトの書き出し操作が見つかりません';
