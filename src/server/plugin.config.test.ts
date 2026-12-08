// src/server/plugin.config.test.ts
/**
 * GET /api/config（画面向けの起動設定）のルートテスト。
 * aiSetupEnabled は初回の「AI の準備」の全画面を出してよいか（計画 B2b）。試験・監査は SME_TUTORIAL=0 で
 * 起動するので、その時は出ない事、HARNESS_AI_SETUP=0 だけでも止められる事を固定する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleApi } from './plugin';
import * as nativeParts from './optionalNativeParts';

let root: string;
const saved = { tutorial: process.env['SME_TUTORIAL'], setup: process.env['HARNESS_AI_SETUP'], version: process.env['HARNESS_APP_VERSION'] };

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'sme-config-')); });
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  restore('SME_TUTORIAL', saved.tutorial);
  restore('HARNESS_AI_SETUP', saved.setup);
  restore('HARNESS_APP_VERSION', saved.version);
});

async function getConfig(): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  const res = {
    writeHead() { return this; },
    end(text?: string) { body = text ? (JSON.parse(text) as Record<string, unknown>) : {}; },
  } as unknown as ServerResponse;
  const req = { method: 'GET', headers: {}, url: '/api/config', async *[Symbol.asyncIterator]() { /* 本文なし */ } } as unknown as IncomingMessage;
  await handleApi(req, res, new URL('http://localhost/api/config'), root);
  return body;
}

describe('GET /api/config の aiSetupEnabled', () => {
  it('どちらの変数も無ければ true', async () => {
    delete process.env['SME_TUTORIAL'];
    delete process.env['HARNESS_AI_SETUP'];
    expect((await getConfig())['aiSetupEnabled']).toBe(true);
  });
  it('SME_TUTORIAL=0（試験・監査）なら false', async () => {
    process.env['SME_TUTORIAL'] = '0';
    delete process.env['HARNESS_AI_SETUP'];
    const body = await getConfig();
    expect(body['aiSetupEnabled']).toBe(false);
    expect(body['tutorialEnabled']).toBe(false);
  });
  it('HARNESS_AI_SETUP=0 なら false（チュートリアルの設定は変えない）', async () => {
    delete process.env['SME_TUTORIAL'];
    process.env['HARNESS_AI_SETUP'] = '0';
    const body = await getConfig();
    expect(body['aiSetupEnabled']).toBe(false);
    expect(body['tutorialEnabled']).toBe(true);
  });
});

it.each([[true,'paid'],[false,'free']] as const)('reports the edition for packaged .prproj availability %s', async (available,edition) => {
  const probe=vi.spyOn(nativeParts,'projectExportPrprojAvailable').mockReturnValue(available);
  try { expect((await getConfig())['edition']).toBe(edition); }
  finally { probe.mockRestore(); }
});

it('配布アプリの版をランタイム用 package.json より優先する', async () => {
  process.env['HARNESS_APP_VERSION'] = '0.8.42';
  expect((await getConfig())['appVersion']).toBe('0.8.42');
});

it('共通の設定に中立名で読み込みと書き出しの可否を返す', async () => {
  expect(await getConfig()).toMatchObject({
    projectImport: { xml: expect.any(Boolean), prproj: expect.any(Boolean) },
    projectExport: { xml: expect.any(Boolean), prproj: expect.any(Boolean) },
  });
});

it('同梱の読み込み API と .prproj 読み込みを製品の版と別に返す', async () => {
  const probe = vi.spyOn(nativeParts, 'projectExportPrprojAvailable').mockReturnValue(false);
  const importProbe = vi.spyOn(nativeParts, 'projectImportCapabilities').mockReturnValue({ xml: true, prproj: false });
  try {
    const body = await getConfig();
    expect(body.edition).toBe('free');
    expect(body.projectImport).toEqual({ xml: true, prproj: false });
  } finally { probe.mockRestore(); importProbe.mockRestore(); }
});

it('設定と自動保存の既定は書き出し部品の非同期確認を待たずに返る', async () => {
  const autoSave = process.env.SME_AUTO_SAVE;
  const prproj = nativeParts.projectExportPrprojAvailable();
  expect(typeof prproj).toBe('boolean');
  process.env.SME_AUTO_SAVE = '0';
  const answer = getConfig();
  try {
    expect(await Promise.race([answer, new Promise(resolve => setImmediate(() => resolve('still waiting')))]))
      .toMatchObject({ edition: prproj ? 'paid' : 'free', projectExport: { prproj }, autoSaveDefaultEnabled: false });
  } finally {
    await answer;
    restore('SME_AUTO_SAVE', autoSave);
  }
});

describe('GET /api/config の projectRoot', () => {
  it('案件の置き場（保存先）を返す（初回の案内が表示する）', async () => {
    expect((await getConfig())['projectRoot']).toBe(root);
  });
});
