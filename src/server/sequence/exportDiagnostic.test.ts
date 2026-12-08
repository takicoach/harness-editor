import { link, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { waitForExportFinish, writeExportDiagnostic, type ExportDiagnostic } from './exportDiagnostic';

it('bounds records shared by successive job writers, even with concurrent entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'export-diagnostics-'));
  try {
    const entry = {stage:'decode',outcome:'timeout'} as const;
    for (let index = 0; index < 31; index++) await writeExportDiagnostic(root, entry);
    await Promise.all(Array.from({length: 8}, () => writeExportDiagnostic(root, entry)));
    await writeExportDiagnostic(root, {stage:'page',outcome:'failed'});
    const files = await readdir(root);
    expect(files).toHaveLength(32);
    const content = await Promise.all(files.map(file => readFile(join(root,file),'utf8')));
    expect(content.filter(line => JSON.parse(line).stage === 'page')).toHaveLength(1);
    expect(content.reduce((sum, line) => sum + Buffer.byteLength(line), 0)).toBeLessThanOrEqual(32 * 256);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rotates owned records without replacing unrelated content in a numbered slot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'export-diagnostics-'));
  try {
    const foreign = join(root,'1.json');
    await writeFile(foreign, '{"unrelated":true}');
    const linked = join(root,'outside-numbered-slots');
    const linkedText = '{"at":"2000-01-01T00:00:00.000Z","stage":"draw","outcome":"failed"}\n';
    await writeFile(linked,linkedText);
    await link(linked,join(root,'2.json'));
    for (let frame=1; frame<=30; frame++) await writeExportDiagnostic(root,{stage:'draw',outcome:'failed',frame});
    await Promise.all([32,33,34].map(frame=>writeExportDiagnostic(root,{stage:'draw',outcome:'failed',frame})));
    expect(await readFile(foreign,'utf8')).toBe('{"unrelated":true}');
    expect(await readFile(linked,'utf8')).toBe(linkedText);
    expect(await readFile(join(root,'2.json'),'utf8')).toBe(linkedText);
    const files = (await readdir(root)).filter(file=>file.endsWith('.json'));
    expect(files).toHaveLength(32);
    const entries = await Promise.all(files.map(async file=>JSON.parse(await readFile(join(root,file),'utf8'))));
    expect(entries.map(entry=>entry.frame)).toEqual(expect.arrayContaining([32,33,34]));
    expect(entries.map(entry=>entry.frame)).not.toEqual(expect.arrayContaining([1,2,3]));
  } finally { await rm(root,{recursive:true,force:true}); }
});

it('keeps successful finish silent and attributes slow finish as pending without failing it', async () => {
  vi.useFakeTimers();
  try {
    const report = vi.fn((_entry: ExportDiagnostic) => { throw new Error('storage unavailable'); });
    await expect(waitForExportFinish(Promise.resolve(), report)).resolves.toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    let finish!: () => void;
    const pending = waitForExportFinish(new Promise<void>(resolve => { finish = resolve; }), report);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(report).toHaveBeenCalledExactlyOnceWith({ stage:'finish', outcome:'pending' });
    finish();
    await expect(pending).resolves.toBeUndefined();
    expect(report.mock.calls.map(([entry])=>entry)).toEqual([
      {stage:'finish',outcome:'pending'}, {stage:'finish',outcome:'completed',afterWait:true},
    ]);
    const original = new Error('original error');
    let fail!: (error: Error)=>void;
    const failure = waitForExportFinish(new Promise<void>((_,reject)=>{fail=reject;}), report);
    await vi.advanceTimersByTimeAsync(10_000);
    const result = expect(failure).rejects.toBe(original);
    fail(original);
    await result;
    expect(report).toHaveBeenLastCalledWith({stage:'finish',outcome:'failed',afterWait:true});
  } finally { vi.useRealTimers(); }
});
