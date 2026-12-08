import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {handleSecretMessage} = createRequire(import.meta.url)('./secrets.cjs');
const fake = (available = true) => ({isEncryptionAvailable: () => available, encryptString: s => Buffer.from(`enc:${s}`), decryptString: b => b.toString().replace(/^enc:/, '')});

test('safeStorage で暗号化して 0600 で置き、読み出す。平文は残さない', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-secret-'));
  try {
    assert.deepEqual(handleSecretMessage({type: 'secret', id: '1', op: 'set', name: 'research-a', value: 'v-1'}, {safeStorage: fake(), dir, fs}), {type: 'secret-reply', id: '1', ok: true});
    const file = join(dir, 'research-a.bin');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'latin1'), 'enc:v-1');
    assert.deepEqual(handleSecretMessage({type: 'secret', id: '2', op: 'get', name: 'research-a'}, {safeStorage: fake(), dir, fs}), {type: 'secret-reply', id: '2', ok: true, value: 'v-1'});
    assert.deepEqual(handleSecretMessage({type: 'secret', id: '3', op: 'remove', name: 'research-a'}, {safeStorage: fake(), dir, fs}), {type: 'secret-reply', id: '3', ok: true});
    assert.deepEqual(handleSecretMessage({type: 'secret', id: '4', op: 'get', name: 'research-a'}, {safeStorage: fake(), dir, fs}), {type: 'secret-reply', id: '4', ok: true, value: null});
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
test('暗号化が使えない・名前が違う時は断り、ほかの知らせは null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-secret-'));
  try {
    assert.equal(handleSecretMessage({type: 'secret', id: '1', op: 'set', name: 'research-a', value: 'v'}, {safeStorage: fake(false), dir, fs}).error, 'unavailable');
    assert.equal(handleSecretMessage({type: 'secret', id: '2', op: 'set', name: '../x', value: 'v'}, {safeStorage: fake(), dir, fs}).error, 'invalid');
    assert.equal(handleSecretMessage({type: 'ready'}, {safeStorage: fake(), dir, fs}), null);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
