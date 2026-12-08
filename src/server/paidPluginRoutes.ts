import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { paidPluginManagement, paidPluginSelection, type PaidPluginConfirmation, type PaidPluginDesktopCatalog, type PaidPluginList,
  type PaidPluginManagement } from '../shared/paidPluginProtocol';
import { HttpError, sendApiError, sendJson } from './http';
import { isAllowedLocalRequest } from './localGuard';
import { paidPluginsBusy, paidPluginsUnavailable, paidPluginStale, type PaidPluginDesktop } from './paidPlugin/desktopBridge';
import { readJsonBody } from './readBody';

const ROOT = '/api/paid-plugins';
export const emptyPaidPluginList = (): PaidPluginList => ({ available: false, installed: [], candidates: [] });
export const isPaidPluginRoute = (path: string): boolean => path === ROOT || path.startsWith(ROOT + '/');
type Snapshot = PaidPluginDesktopCatalog['candidates'][number];
type ListedCandidate = PaidPluginList['candidates'][number];
interface Selection { snapshot: Snapshot; listed: ListedCandidate }
const versionKey = (candidate: Snapshot) => `${candidate.id}:${candidate.version}`;

/** Process-local list and "later" state. Only the parent can open a confirmation or act on it. */
export class PaidPluginRoutes {
  private candidates = new Map<string, Selection>();
  private readonly laterVersions = new Set<string>();
  private confirming?: { key: string; request: Promise<PaidPluginConfirmation> };
  private refresh?: Promise<PaidPluginList>;
  private settings?: Pick<PaidPluginList, 'installed' | 'restartRequired'>;

  constructor(private readonly desktop: PaidPluginDesktop) {}

  list(): Promise<PaidPluginList> {
    if (!this.desktop.available()) {
      this.candidates.clear();
      this.settings = undefined;
      return Promise.resolve(emptyPaidPluginList());
    }
    return this.refresh ??= this.load().finally(() => { this.refresh = undefined; });
  }

  private async load(): Promise<PaidPluginList> {
    const catalog = await this.desktop.catalog();
    if (!this.desktop.available()) { this.candidates.clear(); this.settings = undefined; return emptyPaidPluginList(); }
    const previous = new Map([...this.candidates.values()].map(item => [versionKey(item.snapshot), item]));
    const seen = new Set<string>(), next = new Map<string, Selection>();
    for (const snapshot of catalog.candidates) {
      const key = versionKey(snapshot);
      if (seen.has(key) || this.laterVersions.has(key)) continue;
      seen.add(key);
      const old = previous.get(key), { id, name, version, snapshotId, archiveSha256 } = snapshot;
      const candidateId = old?.snapshot.snapshotId === snapshotId && old.snapshot.archiveSha256 === archiveSha256
        ? old.listed.candidateId : randomUUID();
      next.set(candidateId, { snapshot, listed: { candidateId, id, name, version } });
    }
    this.candidates = next;
    const installed = catalog.installed.map(({ id, name, version, state, previousVersion }) => ({
      id, name, version, state, ...(previousVersion ? { previousVersion } : {}),
    }));
    this.settings = catalog.management ? { installed, restartRequired: catalog.restartRequired } : undefined;
    return { available: true, installed, candidates: [...next.values()].map(item => item.listed),
      ...(this.settings ? { management: true, ...(this.settings.restartRequired ? { restartRequired: true } : {}) } : {}),
      ...(catalog.operationPending ? { operationPending: true } : {}),
      ...(catalog.discoveryFailed ? { discoveryFailed: true } : {}) };
  }

  private selection(candidateId: string): Selection {
    if (!this.desktop.available()) throw paidPluginsUnavailable();
    const selected = this.candidates.get(candidateId);
    if (!selected) throw paidPluginStale();
    return selected;
  }

  later(candidateId: string): void {
    this.laterVersions.add(versionKey(this.selection(candidateId).snapshot));
    this.candidates.delete(candidateId);
  }

  async confirm(candidateId: string): Promise<PaidPluginConfirmation> {
    const { snapshotId, archiveSha256 } = this.selection(candidateId).snapshot;
    return this.ask(`candidate:${candidateId}`, () => this.desktop.requestConfirmation({ snapshotId, archiveSha256 }));
  }

  async manage(action: PaidPluginManagement): Promise<PaidPluginConfirmation> {
    if (!this.desktop.available() || !this.settings) throw paidPluginsUnavailable();
    if (action.action === 'restart' && !this.settings.restartRequired) throw paidPluginStale();
    if (action.action === 'remove' || action.action === 'rollback') {
      const selected = this.settings.installed.find(item => item.id === action.pluginId && item.version === action.version);
      if (!selected || (action.action === 'rollback' && selected.previousVersion !== action.previousVersion)) throw paidPluginStale();
    }
    return this.ask(`settings:${JSON.stringify(action)}`, () => this.desktop.requestManagement(action));
  }

  private ask(key: string, confirm: () => Promise<PaidPluginConfirmation>): Promise<PaidPluginConfirmation> {
    if (this.confirming) {
      if (this.confirming.key !== key) throw paidPluginsBusy();
      return this.confirming.request;
    }
    const request = confirm().finally(() => { this.confirming = undefined; });
    this.confirming = { key, request };
    return request;
  }
}

export async function handlePaidPluginRoute(req: IncomingMessage, res: ServerResponse, url: URL, service: PaidPluginRoutes): Promise<boolean> {
  const path = url.pathname;
  if (!isPaidPluginRoute(path)) return false;
  try {
    if (!isAllowedLocalRequest(req.headers)) throw new HttpError(403, 'ローカル以外からのアクセスは許可されていません');
    if (url.search) throw new HttpError(400, 'この経路にはクエリを指定できません');
    if (path === ROOT) {
      if (req.method !== 'GET') throw new HttpError(405, 'GET で送ってください');
      const result = await service.list();
      if (!res.destroyed) sendJson(res, 200, result);
      return true;
    }
    if (path !== ROOT + '/confirm' && path !== ROOT + '/later' && path !== ROOT + '/manage') throw new HttpError(404, 'この経路はありません');
    if (req.method !== 'POST') throw new HttpError(405, 'POST で送ってください');
    const body = await readJsonBody(req, 1024);
    if (path === ROOT + '/manage') {
      const action = paidPluginManagement.safeParse(body);
      if (!action.success) throw new HttpError(400, '操作を選んでください');
      if (!res.destroyed) {
        const result = await service.manage(action.data);
        if (!res.destroyed) sendJson(res, 202, result);
      }
      return true;
    }
    const input = paidPluginSelection.safeParse(body);
    if (!input.success) throw new HttpError(400, '一覧の候補IDを指定してください');
    if (res.destroyed) return true;
    if (path === ROOT + '/later') {
      service.later(input.data.candidateId);
      sendJson(res, 200, { hidden: true });
    } else {
      const result = await service.confirm(input.data.candidateId);
      if (!res.destroyed) sendJson(res, 202, result);
    }
  } catch (error) {
    if (!res.destroyed) sendApiError(res, error instanceof HttpError ? error : new HttpError(500, 'プラグインの確認を完了できませんでした'));
  }
  return true;
}
