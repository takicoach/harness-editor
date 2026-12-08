import { randomUUID } from 'node:crypto';
import { paidPluginCatalog, paidPluginConfirmation, paidPluginReady, type PaidPluginConfirmation, type PaidPluginDesktopCatalog,
  type PaidPluginDesktopOperation, type PaidPluginDesktopRequest, type PaidPluginManagement, type PaidPluginSnapshot } from '../../shared/paidPluginProtocol';
import { HttpError } from '../http';

export interface PaidPluginDesktop {
  available(): boolean;
  catalog(): Promise<PaidPluginDesktopCatalog>;
  requestConfirmation(snapshot: PaidPluginSnapshot): Promise<PaidPluginConfirmation>;
  requestManagement(action: PaidPluginManagement): Promise<PaidPluginConfirmation>;
}

interface ParentChannel {
  readonly connected?: boolean;
  send(message: PaidPluginDesktopRequest, callback: (error: Error | null) => void): unknown;
  on(event: 'message' | 'disconnect', listener: (value?: unknown) => void): unknown;
  off(event: 'message' | 'disconnect', listener: (value?: unknown) => void): unknown;
}
export const paidPluginsUnavailable = () => new HttpError(503, 'プラグインの追加を頼めるデスクトップの準備ができていません',
  { reason: 'PAID_PLUGINS_UNAVAILABLE' });
export const paidPluginStale = () => new HttpError(404, 'プラグインの候補が見つかりません。一覧を開き直してください',
  { reason: 'PAID_PLUGIN_CANDIDATE_NOT_FOUND' });
export const paidPluginsBusy = () => new HttpError(409, '別のプラグインの確認が進行中です', { reason: 'PAID_PLUGINS_BUSY' });
const notResponding = () => new HttpError(503, 'プラグインの確認先が応答しません', { reason: 'PAID_PLUGINS_UNRESPONSIVE' });

function desktopChannel(): ParentChannel | undefined {
  if (process.env.HARNESS_DESKTOP_SECRETS !== '1' || typeof process.send !== 'function') return;
  return { get connected() { return process.connected; },
    send: (message, callback) => process.send!(message, callback),
    on: (event, listener) => process.on(event, listener), off: (event, listener) => process.off(event, listener) };
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Wait only for the trusted Electron parent and only after it advertises this protocol. */
export function createPaidPluginDesktopBridge(channel = desktopChannel(), limitMs = 15_000): PaidPluginDesktop & { close(): void } {
  const pending = new Map<string, { accept(result: unknown): void; reject(error: Error): void }>();
  let ready = false, closed = false;
  const available = () => !closed && ready && channel?.connected === true;
  const onMessage = (message: unknown) => {
    if (!record(message)) return;
    if (message.type === paidPluginReady.type) { ready = true; return; }
    if (message.type !== 'paid-plugin-reply' || typeof message.id !== 'string') return;
    const request = pending.get(message.id);
    if (!request) return;
    if (message.ok === true) request.accept(message.result);
    else if (message.ok === false && message.reason === 'stale') request.reject(paidPluginStale());
    else if (message.ok === false && message.reason === 'busy') request.reject(paidPluginsBusy());
    else if (message.ok === false && message.reason === 'storage-unresponsive')
      request.reject(new HttpError(503, 'プラグインのファイルがある場所が応答しません', { reason: 'PAID_PLUGINS_STORAGE_UNRESPONSIVE' }));
    else if (message.ok === false && message.reason === 'incompatible')
      request.reject(new HttpError(400, 'この版のアプリでは使えません', { reason: 'PAID_PLUGIN_INCOMPATIBLE' }));
    else if (message.ok === false && message.reason === 'invalid-file')
      request.reject(new HttpError(400, '選んだファイルは追加できません', { reason: 'PAID_PLUGIN_INVALID_FILE' }));
    else request.reject(paidPluginsUnavailable());
  };
  const onDisconnect = () => {
    ready = false;
    for (const request of pending.values()) request.reject(paidPluginsUnavailable());
  };
  channel?.on('message', onMessage);
  channel?.on('disconnect', onDisconnect);
  const request = (operation: PaidPluginDesktopOperation): Promise<unknown> => {
    if (!available() || !channel) return Promise.reject(paidPluginsUnavailable());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = () => { pending.delete(id); clearTimeout(timer); };
      const fail = (error: Error) => { finish(); reject(error); };
      const timer = setTimeout(() => fail(notResponding()), limitMs);
      pending.set(id, { accept(value) { finish(); resolve(value); }, reject: fail });
      try { channel.send({ type: 'paid-plugin', id, ...operation }, error => { if (error) fail(paidPluginsUnavailable()); }); }
      catch { fail(paidPluginsUnavailable()); }
    });
  };
  const confirm = async (operation: Extract<PaidPluginDesktopOperation, { op: 'confirm' | 'manage' }>) => {
    const parsed = paidPluginConfirmation.safeParse(await request(operation));
    if (!parsed.success) throw paidPluginsUnavailable();
    return parsed.data;
  };
  return {
    available,
    async catalog() {
      const parsed = paidPluginCatalog.safeParse(await request({ op: 'catalog' }));
      if (!parsed.success) throw paidPluginsUnavailable();
      return parsed.data;
    },
    requestConfirmation: snapshot => confirm({ op: 'confirm', ...snapshot }),
    requestManagement: action => confirm({ op: 'manage', ...action }),
    close() {
      closed = true;
      onDisconnect();
      channel?.off('message', onMessage);
      channel?.off('disconnect', onDisconnect);
    },
  };
}
