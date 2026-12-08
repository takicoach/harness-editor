import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LibraryError } from '../library/catalog';
import { withLock } from '../library/save';

const stages = ['prepare','draw','decode','compose','present','capture','finish','page'] as const;
const outcomes = ['timeout','failed','pending','completed'] as const;

export type ExportDiagnostic = {
  stage: typeof stages[number];
  outcome: typeof outcomes[number];
  frame?: number;
  rendererCrashed?: boolean;
  gpuContextLost?: true;
  browserDisconnected?: boolean;
  afterWait?: true;
};
type Report = (entry: ExportDiagnostic) => void;

export function emitDiagnostic(sink: Report | undefined, entry: ExportDiagnostic): void {
  try { sink?.(entry); } catch { /* Local diagnostics must not affect the export. */ }
}

const maxRecords = 32;
const maxBytes = 256;
function recordLine(at: string, entry: ExportDiagnostic): string {
  const { stage, outcome, frame, rendererCrashed, gpuContextLost, browserDisconnected, afterWait } = entry;
  return JSON.stringify({ at, stage, outcome, frame, rendererCrashed, gpuContextLost, browserDisconnected, afterWait }) + '\n';
}

async function ownedSlot(path: string) {
  const stat = await lstat(path);
  // Never follow or overwrite links, directories or unexpectedly large files.
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) return;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let line: string;
  try {
    if (!sameSlot(stat,await file.stat())) return;
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes,0,bytes.length,0);
    if (bytesRead > maxBytes) return;
    line = bytes.toString('utf8',0,bytesRead);
  } finally { await file.close(); }
  try {
    const entry = JSON.parse(line);
    if (typeof entry.at !== 'string' || new Date(entry.at).toISOString() !== entry.at ||
      !stages.includes(entry.stage) || !outcomes.includes(entry.outcome) ||
      (entry.frame !== undefined && (!Number.isSafeInteger(entry.frame) || entry.frame < 1)) ||
      [entry.rendererCrashed,entry.gpuContextLost,entry.browserDisconnected,entry.afterWait]
        .some(value => value !== undefined && typeof value !== 'boolean') ||
      recordLine(entry.at,entry) !== line) return;
    return { path, stat, at: entry.at as string };
  } catch { return; }
}

function sameSlot(before: Stats, current: Stats): boolean {
  return current.isFile() && current.nlink === 1 && before.dev === current.dev &&
    before.ino === current.ino && before.ctimeMs === current.ctimeMs;
}

/** Numbered slots and cross-process serialization bound the diagnostic payload across launches. */
export async function writeExportDiagnostic(directory: string, entry: ExportDiagnostic): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) return;
  const names = Array.from({length:maxRecords},(_,index)=>`${index + 1}.json`);
  for (let attempt=0; attempt<80; attempt++) {
    try {
      await withLock(directory,async () => {
        const line = recordLine(new Date().toISOString(),entry);
        if (Buffer.byteLength(line) > maxBytes) return;
        const existing = new Set(await readdir(directory));
        const free = names.find(name=>!existing.has(name));
        let path = free === undefined ? undefined : join(directory,free);
        if (!path) {
          const slots = await Promise.all(names.map(name=>ownedSlot(join(directory,name))));
          const oldest = slots.reduce<(typeof slots)[number]>((oldest,slot)=>
            slot && (!oldest || slot.at < oldest.at || (slot.at === oldest.at && slot.stat.mtimeMs < oldest.stat.mtimeMs)) ? slot : oldest, undefined);
          if (!oldest) return;
          if (!sameSlot(oldest.stat,await lstat(oldest.path))) return;
          path = oldest.path;
          await unlink(path);
        }
        await writeFile(path,line,{flag:'wx',mode:0o600});
      },'rotation.lock');
      return;
    } catch (error) {
      if (!(error instanceof LibraryError) || error.status !== 409) throw error;
      await delay(10);
    }
  }
}

export function recordExportDiagnostic(entry: ExportDiagnostic): void {
  const userDir = process.env.HARNESS_USER_DIR ?? join(homedir(), '.harness-editor');
  void writeExportDiagnostic(join(userDir, 'export-diagnostics'), entry).catch(() => undefined);
}

export async function waitForExportFinish(finish: Promise<void>, report: Report): Promise<void> {
  let reported = false;
  const waiting = setTimeout(() => {
    reported = true;
    emitDiagnostic(report, { stage: 'finish', outcome: 'pending' });
  }, 10_000);
  try { await finish; }
  catch (error) {
    emitDiagnostic(report, { stage: 'finish', outcome: 'failed', ...(reported ? {afterWait:true} : {}) });
    throw error;
  } finally { clearTimeout(waiting); }
  if (reported) emitDiagnostic(report, { stage: 'finish', outcome: 'completed', afterWait:true });
}
