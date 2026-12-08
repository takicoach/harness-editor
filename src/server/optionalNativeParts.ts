import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { exchangeImportUnavailable, exchangeXmlPackaged } from './projectExchangeWire';
import { packagedFile, partFailure, partHasFunctions, startPart } from './startupPart';

type ImportHandler = (req: IncomingMessage, res: ServerResponse, url: URL, root: string, method: string,
  requireParam: (url: URL, name: string) => string) => Promise<void>;

export interface ProjectImportApi {
  create: ImportHandler;
  sequences: ImportHandler;
  prprojImportAvailable(): boolean;
}

export function projectImportPartsAt(file: string | undefined) {
  const apiFile = packagedFile(file);
  return {
    xmlInstalled: apiFile.state === 'ready',
    start: () => startPart<{ default: ProjectImportApi }>(apiFile, module =>
      partHasFunctions(module.default, 'create', 'sequences', 'prprojImportAvailable')),
  };
}

const local = (url: URL) => url.protocol === 'file:' ? fileURLToPath(url) : undefined;
const importParts = projectImportPartsAt(local(new URL('./projectExchangeParts/projectExchangeImport.paid.ts', import.meta.url)));
const projectExportFile = packagedFile(local(new URL('./sequence/prprojArtifact.ts', import.meta.url)));
const [importApi, projectExport] = await Promise.all([importParts.start(),
  startPart(projectExportFile, module => partHasFunctions(module, 'precheckPrproj', 'writePrprojArtifact'))]);

export const projectImportCapabilities = () => importApi.state !== 'ready'
  ? { xml: false, prproj: false } : { xml: true, prproj: importApi.module.default.prprojImportAvailable() };
export const projectImportPrprojAvailable = () => projectImportCapabilities().prproj;
export const projectExportXmlAvailable = () => exchangeXmlPackaged;
export const projectExportPrprojAvailable = () => projectExport.state === 'ready';

export const startupPrprojExport = () => projectExport;

export function loadProjectImportApi(): ProjectImportApi {
  if (importApi.state !== 'ready') throw partFailure(importApi, exchangeImportUnavailable);
  return importApi.module.default;
}
