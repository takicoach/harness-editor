import { z } from 'zod';

const pluginId = z.enum(['harness.pro', 'harness.telop']);
const version = z.string().regex(/^(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})\.(0|[1-9][0-9]{0,14})$/);
const plugin = z.object({
  id: pluginId,
  name: z.string().min(1).max(200),
  version,
});
const installed = plugin.extend({ state: z.enum(['active', 'incompatible', 'inactive']), previousVersion: version.optional() });
const snapshot = z.object({
  snapshotId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  archiveSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const desktopCandidate = plugin.extend(snapshot.shape);
const settings = { management: z.boolean().optional(), restartRequired: z.boolean().optional(),
  operationPending: z.boolean().optional(), discoveryFailed: z.boolean().optional() };
export const paidPluginCatalog = z.object({ ...settings, installed: z.array(installed).max(2), candidates: z.array(desktopCandidate).max(20) });
export const paidPluginCandidateId = z.string().uuid();
export const paidPluginSelection = z.object({ candidateId: paidPluginCandidateId }).strict();
export const paidPluginConfirmation = z.object({ requested: z.literal(true) });
export const paidPluginList = z.object({ ...settings, available: z.boolean(), installed: paidPluginCatalog.shape.installed,
  candidates: z.array(plugin.extend({ candidateId: paidPluginCandidateId })).max(20) });
/** The renderer can request a native dialog but supplies no local path or approval. */
export const paidPluginManagement = z.discriminatedUnion('action', [
  z.object({ action: z.literal('choose') }).strict(),
  z.object({ action: z.literal('remove'), pluginId, version }).strict(),
  z.object({ action: z.literal('rollback'), pluginId, version, previousVersion: version }).strict(),
  z.object({ action: z.literal('restart') }).strict(),
]);

export type PaidPluginDesktopCatalog = z.infer<typeof paidPluginCatalog>;
export type PaidPluginSnapshot = z.infer<typeof snapshot>;
export type PaidPluginConfirmation = z.infer<typeof paidPluginConfirmation>;
export type PaidPluginList = z.infer<typeof paidPluginList>;
export type PaidPluginManagement = z.infer<typeof paidPluginManagement>;

/** Private process IPC. The parent owns these snapshot identifiers and the confirmation dialog. */
export type PaidPluginDesktopOperation =
  | { op: 'catalog' }
  | ({ op: 'confirm' } & PaidPluginSnapshot)
  | ({ op: 'manage' } & PaidPluginManagement);
export type PaidPluginDesktopRequest = { type: 'paid-plugin'; id: string } & PaidPluginDesktopOperation;
export type PaidPluginDesktopReply = { type: 'paid-plugin-reply'; id: string } & (
  | { ok: true; result: PaidPluginDesktopCatalog | PaidPluginConfirmation }
  | { ok: false; reason: 'unavailable' | 'stale' | 'busy' | 'storage-unresponsive' | 'incompatible' | 'invalid-file' }
);
export const paidPluginReady = { type: 'paid-plugin-ready' } as const;
