import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSecretStore, type SecretChannel, type SecretReply, type SecretRequest } from './secretStore';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'secret-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const VALUE = 'k-test-0123456789';

describe('合言葉の保存（ファイル: 開発用のブラウザ版）', () => {
  it('フォルダ 0700・ファイル 0600 で置き、読み出せる。消せる', async () => {
    const store = createSecretStore({ channel: null, dir: join(dir, 'secrets') });
    expect(await store.has('research-a')).toBe(false);
    await store.set('research-a', VALUE);
    expect(await store.get('research-a')).toBe(VALUE);
    expect(statSync(join(dir, 'secrets')).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'secrets', 'research-a.secret')).mode & 0o777).toBe(0o600);
    await store.remove('research-a');
    expect(await store.has('research-a')).toBe(false);
  });
  it('名前の形が違えば断り、エラー文に値を入れない', async () => {
    const store = createSecretStore({ channel: null, dir });
    const error = (await store.set('../x', VALUE).catch(e => e as Error)) as Error;
    expect(error).toMatchObject({ code: 'INVALID' });
    expect(String(error.message)).not.toContain(VALUE);
    expect(readdirSync(dir)).toEqual([]);
  });
});
describe('合言葉の保存（IPC: デスクトップ版）', () => {
  it('main に頼み、ファイルには書かない。main が使えないと言えば UNAVAILABLE', async () => {
    const sent: SecretRequest[] = []; const saved = new Map<string, string>();
    const channel: SecretChannel = { request: async message => {
      sent.push(message);
      if (message.op === 'set') { saved.set(message.name, message.value!); return { type: 'secret-reply', id: message.id, ok: true }; }
      if (message.op === 'get') return { type: 'secret-reply', id: message.id, ok: true, value: saved.get(message.name) ?? null };
      return { type: 'secret-reply', id: message.id, ok: true };
    } };
    const store = createSecretStore({ channel, dir });
    await store.set('research-a', VALUE);
    expect(await store.get('research-a')).toBe(VALUE);
    expect(readdirSync(dir)).toEqual([]);
    const refusing: SecretChannel = { request: async message => ({ type: 'secret-reply', id: message.id, ok: false, error: 'unavailable' }) as SecretReply };
    await expect(createSecretStore({ channel: refusing, dir }).set('research-a', VALUE)).rejects.toMatchObject({ code: 'UNAVAILABLE', message: 'この Mac では合言葉を安全に保存できません' });
  });
});
