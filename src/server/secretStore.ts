/**
 * 合言葉の保存（計画 4）。デスクトップ版は Electron の main に IPC で頼み、main が safeStorage で暗号化して userData に置く。
 * 開発用のブラウザ版（IPC が無い）は HARNESS_SECRET_DIR（既定 ~/.harness-editor/secrets）に 0600 で置く（同じ利用者の権限で動く AI からは読める）。
 * 値は環境変数・ログ・エラー文に入れない。
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SECRET_NAME = /^[a-z0-9-]{1,40}$/;
export type SecretRequest = { type: 'secret'; id: string; op: 'get' | 'set' | 'remove'; name: string; value?: string };
export type SecretReply = { type: 'secret-reply'; id: string; ok: boolean; value?: string | null; error?: 'unavailable' | 'invalid' | 'failed' };
export interface SecretChannel { request(message: SecretRequest): Promise<SecretReply> }
export interface SecretStore { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; remove(name: string): Promise<void>; has(name: string): Promise<boolean> }
const MESSAGE = { UNAVAILABLE: 'この Mac では合言葉を安全に保存できません', INVALID: '合言葉の形が正しくありません', FAILED: '合言葉を保存できませんでした' } as const;
export class SecretStoreError extends Error {
  constructor(readonly code: keyof typeof MESSAGE) { super(MESSAGE[code]); this.name = 'SecretStoreError'; }
}
/** main との IPC（process.send）。返事は id で突き合わせ、10 秒で諦める。 */
export function ipcSecretChannel(proc: NodeJS.Process = process): SecretChannel | null {
  if (!proc.send) return null;
  const waiting = new Map<string, (reply: SecretReply) => void>();
  proc.on('message', (message: unknown) => {
    const reply = message as SecretReply;
    if (reply?.type === 'secret-reply' && typeof reply.id === 'string') { waiting.get(reply.id)?.(reply); waiting.delete(reply.id); }
  });
  return { request: message => new Promise((done, fail) => {
    const timer = setTimeout(() => { waiting.delete(message.id); fail(new SecretStoreError('FAILED')); }, 10_000);
    waiting.set(message.id, reply => { clearTimeout(timer); done(reply); });
    proc.send!(message);
  }) };
}
export function createSecretStore(deps: { channel?: SecretChannel | null; dir?: string } = {}): SecretStore {
  const channel = deps.channel === undefined ? (process.env.HARNESS_DESKTOP_SECRETS === '1' ? ipcSecretChannel() : null) : deps.channel;
  const dir = deps.dir ?? process.env.HARNESS_SECRET_DIR ?? join(homedir(), '.harness-editor', 'secrets');
  const check = (name: string) => { if (!SECRET_NAME.test(name)) throw new SecretStoreError('INVALID'); };
  const ask = async (op: SecretRequest['op'], name: string, value?: string) => {
    const reply = await channel!.request({ type: 'secret', id: randomUUID(), op, name, ...(value === undefined ? {} : { value }) });
    if (!reply.ok) throw new SecretStoreError(reply.error === 'unavailable' ? 'UNAVAILABLE' : reply.error === 'invalid' ? 'INVALID' : 'FAILED');
    return reply.value ?? null;
  };
  const file = (name: string) => join(dir, `${name}.secret`);
  const store: SecretStore = {
    async get(name) { check(name); if (channel) return ask('get', name); return existsSync(file(name)) ? readFileSync(file(name), 'utf8') : null; },
    async set(name, value) {
      check(name);
      if (!value || value.length > 4096) throw new SecretStoreError('INVALID');
      if (channel) { await ask('set', name, value); return; }
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
        const temporary = `${file(name)}.${randomUUID()}.tmp`;
        writeFileSync(temporary, value, { mode: 0o600 }); renameSync(temporary, file(name));
      } catch { throw new SecretStoreError('FAILED'); }
    },
    async remove(name) { check(name); if (channel) { await ask('remove', name); return; } rmSync(file(name), { force: true }); },
    async has(name) { return (await store.get(name)) !== null; },
  };
  return store;
}
export const secretStore = createSecretStore();
