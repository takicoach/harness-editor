import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';
import { listVersions } from './versions';

let fixture: ImportedProjectFixture;
beforeEach(async () => { fixture = await createImportedProject(); });
afterEach(() => fixture.cleanup());

const TIMES = 30;
const run = (tag: string) => new Promise<number>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '__fixtures__/recordVersionsWorker.mjs'), fixture.dir, tag, String(TIMES)], { stdio: 'inherit' });
  child.on('error', reject); child.on('exit', code => resolve(code ?? 1));
});

it('2 つのプロセスが同じ案件へ同時に名前付きの版を残しても、目録の版は全部そろい、控えも全部ある', async () => {
  expect(await Promise.all([run('a'), run('b')])).toEqual([0, 0]);
  const entries = listVersions(fixture.dir);
  const missing = entries.filter(entry => !existsSync(join(fixture.dir, '.harness/versions', `${entry.contentHash}.json.gz`)));
  expect(missing.map(entry => entry.label)).toEqual([]);
  expect(entries.filter(entry => entry.kind === 'named')).toHaveLength(2 * TIMES);
}, 60_000);
