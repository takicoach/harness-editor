import { win32 } from 'node:path';
import { getSystemErrorMap } from 'node:util';

// A slash after Japanese text can be a separator in ordinary guidance. A quoted or
// leading absolute path can still start with a non-ASCII folder name.
const pathStart = /\b(?:https?|file|wss?):\/\/|[A-Za-z]:[\\/]|~[\\/]|\.\.?[\\/]|(?<![A-Za-z0-9_.\\/])(?:\\{1,2}(?=[^\s\\/])|\/{1,2}(?=[A-Za-z0-9~.]))|(?<![^'"\x60「『])\/{1,2}(?=[^\s\\/'"\x60「」『』])/i;
const exception = /(?:^|[:：]\s*)(?:Error|[A-Z]\w*(?:Error|Exception))\s*:\s*|\b(?:browserType\.launch|Command failed|Protocol error)\b/;
const guidanceWrapper = /^\s*(?:(?:frame|page)\.evaluate:\s*)?Error:\s*(?=.*[ぁ-んァ-ヶ一-龠])/;
const systemCodes = new Set([...getSystemErrorMap().values()].map(([code]) => code));
const generic = '書き出しに必要なファイルや処理を確認できませんでした';

function hasDiagnostics(line: string): boolean {
  if (pathStart.test(line) || exception.test(line)) return true;
  return [...line.matchAll(/(?:^|:\s+)(E[A-Z0-9_]+)(?=:|\s*$)/g)]
    .some(([, code]) => code !== undefined && (code.startsWith('ERR_') || systemCodes.has(code)));
}

function filename(line: string): string {
  const path = pathStart.exec(line);
  if (!path || /^(?:https?|wss?):/i.test(path[0])) return '';
  // Quotes give a complete filename even when there are spaces in a folder or filename.
  const quoted = [...line.matchAll(/'([^']+)'|"([^"]+)"|「([^」]+)」|『([^』]+)』|`([^`]+)`/g)]
    .map(match => match.slice(1).find(Boolean) ?? '').find(value => pathStart.exec(value)?.index === 0);
  const next = path.index + path[0].length;
  const token = quoted ?? path[0] + (/^[^\s'"`「」『』、。，,;:!?()[\]<>]*/.exec(line.slice(next))?.[0] ?? '');
  const name = win32.basename(token);
  if (!/^[^\\/:*?"<>|\x00-\x1f\u007f]+$/.test(name) || name === '.' || name === '..') return '';
  // A final path component without a suffix can be a private directory name.
  return /\.[a-z0-9]{1,12}$/i.test(name) ? name.slice(0, 150) : '';
}

/** Export records retain local diagnostics. Only editor-facing responses pass through here. */
export function exportPublicError(text: string): string {
  if (/\bENOSPC\b|No space left on device/.test(text)) return '保存先の空き容量が足りません。';
  const lines = text.trim().split(/\r?\n/).map(raw => {
    if (/^\s*at\s/.test(raw)) return '';
    const line = raw.replace(guidanceWrapper, '');
    const name = filename(line), suffix = name ? `（${name}）` : '';
    if (/\b(?:EACCES|EPERM)\b|Permission denied/.test(line)) return `ファイルを開く権限がありません${suffix}。`;
    if (/\b(?:ENOENT|ENOTDIR)\b|No such file or directory/.test(line)) return `ファイルが見つかりません${suffix}。`;
    if (!hasDiagnostics(line)) return line;
    const prefix = line.split(/[:：]\s+/, 1)[0]!;
    const guidance = prefix !== line && /[ぁ-んァ-ヶ一-龠]/.test(prefix) && !hasDiagnostics(prefix) ? prefix : '';
    return guidance || name ? `${guidance || generic}${suffix}。` : '';
  }).filter(Boolean);
  return lines.join('\n') || `${generic}。`;
}

export function publicExportJob<T extends { phase: string; error?: string }>(job: T): T {
  return job.error ? { ...job, error: exportPublicError(job.error) } : job;
}
