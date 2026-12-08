import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { SequenceError } from '../core/sequence/errors';
import type { HttpError } from './http';
import { exchangeExportUnavailable } from './projectExchangeWire';
import { startupPrprojExport } from './optionalNativeParts';
import { verifiedSequenceAssetPath } from './sequence/assets';
import { readSequenceComponent } from './sequence/components';
import { UnresponsiveFileError, volumeStalled, watchedFs } from './sequence/fsWatch';
import { openSavedAudio, prepareSequenceAudio } from './sequence/media';
import { hasUnreturnedDigestWork } from './sequence/sharedDigest';
import type { serveSequenceAsset } from './sequence/serveAsset';
import type { SequenceSessionState } from './sequence/service';
import { initializePart, packagedFile, partFailure, partHasFunctions } from './startupPart';

interface ProjectExportContext {
  directory: string;
  projectId: string;
  method: string;
  signal: AbortSignal;
  openSession(): SequenceSessionState;
  admit(): void;
  prprojAvailable(): boolean;
  serveAsset: typeof serveSequenceAsset;
}

export interface ProjectExportApi {
  handle(req: IncomingMessage, res: ServerResponse, url: URL, route: string, context: ProjectExportContext): Promise<void>;
  activeCount(): number;
  isHttpError(error: unknown): error is HttpError;
  isSequenceError(error: unknown): error is SequenceError;
}

export interface ProjectExportServices {
  fileWatch: { UnresponsiveFileError: typeof UnresponsiveFileError; volumeStalled: typeof volumeStalled; watchedFs: typeof watchedFs };
  verifyAsset: typeof verifiedSequenceAssetPath;
  readComponent: typeof readSequenceComponent;
  prepareAudio: typeof prepareSequenceAudio;
  openAudio: typeof openSavedAudio;
  hasUnreturnedDigestWork: typeof hasUnreturnedDigestWork;
  startupPrprojExport: typeof startupPrprojExport;
}

type ProjectExportPart = { createProjectExportApi(services: ProjectExportServices): ProjectExportApi };
const local = (url: URL) => url.protocol === 'file:' ? fileURLToPath(url) : undefined;
const file = packagedFile(local(new URL('./projectExchangeParts/projectExchangeExport.paid.ts', import.meta.url)));
const part = await initializePart(file, module => {
  if (!partHasFunctions(module, 'createProjectExportApi')) throw new Error('同梱部品の入口が欠けています');
  // Vite may bundle the common server separately. Reuse its live file watch and readers.
  const api = (module as ProjectExportPart).createProjectExportApi({
    fileWatch: { UnresponsiveFileError, volumeStalled, watchedFs },
    verifyAsset: verifiedSequenceAssetPath, readComponent: readSequenceComponent, startupPrprojExport,
    prepareAudio: prepareSequenceAudio, openAudio: openSavedAudio, hasUnreturnedDigestWork,
  });
  if (!partHasFunctions(api, 'handle', 'activeCount', 'isHttpError', 'isSequenceError')) throw new Error('プロジェクト書き出しの API が不完全です');
  return api;
});

export function loadProjectExportApi(): ProjectExportApi {
  if (part.state !== 'ready') throw partFailure(part, exchangeExportUnavailable);
  return part.module;
}

export const activeProjectExportCount = () => part.state === 'ready' ? part.module.activeCount() : 0;
export const projectExportApiAvailable = () => part.state === 'ready';
