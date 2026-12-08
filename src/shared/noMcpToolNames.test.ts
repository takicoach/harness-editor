// AI とエディタの接続を MCP から harness-editor コマンドへ載せ替えた後、AI に届く文やコメントに MCP の道具名が戻ってこないように固定する。
// 道具名が文に残ると、AI は存在しない道具を探して止まる（読み替えの仕組みはもう無い）。
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/** 消した MCP の道具 29 個と、待機の道具。 */
const MCP_TOOL_NAMES = [
  'editor_context', 'editor_guide', 'report_instruction_status', 'editor_projects', 'editor_preferences', 'editor_read', 'editor_validate', 'editor_apply',
  'editor_runs', 'editor_cancel', 'editor_import_media', 'editor_import_runs', 'editor_import_cancel', 'editor_notes',
  'slides_read', 'slides_validate', 'slides_apply_outline', 'slides_apply_pages', 'slides_runs', 'slides_cancel',
  'thumbnail_begin', 'thumbnail_read', 'thumbnail_research', 'thumbnail_research_save', 'thumbnail_frames', 'thumbnail_cutout', 'thumbnail_preview',
  'thumbnail_apply', 'thumbnail_runs', 'get_next_instruction',
];
const NAME_PATTERN = new RegExp(`(?<![A-Za-z0-9_])(${MCP_TOOL_NAMES.join('|')})(?![A-Za-z0-9_])`, 'g');

/** 道具名を含んでよい行（保存される値・照合の鍵）。ファイルと、その行に含まれる文字列で名指しする。 */
const ALLOWED: ReadonlyArray<{ file: string; line: string; why: string }> = [
  { file: 'src/server/thumbnail/agent.ts', line: "handoffRequestHash('thumbnail_apply',",
    why: '二重確定を防ぐ照合の鍵。保存済みの依頼の記録（apply.requestHash）と同じ値で照合するため、名前を変えると確定済みの依頼を再送と見分けられなくなる' },
];

const ROOT = join(__dirname, '..');
const TEXT_FILE = /\.(ts|tsx|mts|js|mjs|cjs|swift|css|html|md|json|txt)$/;
/** 製品のコードではない物。 */
function skipped(path: string): boolean {
  return /\.(test|spec)\./.test(path)
    || path.includes(`${sep}__fixtures__${sep}`); // 試験の素材（案件の写し）
}
function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return skipped(`${path}${sep}`) ? [] : productFiles(path);
    return !skipped(path) && (TEXT_FILE.test(entry.name) || path.endsWith(join('cli', 'bin', 'harness-editor'))) ? [path] : [];
  });
}
function findNames(text: string): string[] {
  return [...text.matchAll(NAME_PATTERN)].map(match => match[1]!);
}

describe('製品のコードに MCP の道具名が残っていない', () => {
  it('探す名前の決まりは、道具名を見つけ、命令の名前や別の語の一部には当たらない', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(30);
    expect(findNames("recovery: 'thumbnail_read で読み直す'・editor_import_media")).toEqual(['thumbnail_read', 'editor_import_media']);
    expect(findNames('harness-editor thumbnail read・harness-editor video import-runs・my_editor_read_x')).toEqual([]);
  });
  it('src の試験でないファイルに、名指しで除いた行のほかに道具名が無い', () => {
    const files = productFiles(ROOT);
    // 走査が空振りしていない事（対象のファイルが実在する）を先に確かめる。
    expect(files.length).toBeGreaterThan(1000);
    expect(files).toContain(join(ROOT, 'shared', 'agentPrompts.ts'));
    const found: string[] = [], allowedHits = new Set<string>();
    for (const file of files) {
      const name = relative(join(ROOT, '..'), file).split(sep).join('/');
      readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
        const names = findNames(line);
        if (names.length === 0) return;
        const allowed = ALLOWED.find(entry => entry.file === name && line.includes(entry.line));
        if (allowed && names.every(tool => allowed.line.includes(tool))) { allowedHits.add(`${allowed.file}:${allowed.line}`); return; }
        found.push(`${name}:${index + 1}: ${names.join(', ')}`);
      });
    }
    expect(found).toEqual([]);
    // 除いた行が無くなったら、除く理由も無くなったので一覧から外す。
    expect([...allowedHits].sort()).toEqual(ALLOWED.map(entry => `${entry.file}:${entry.line}`).sort());
  });
});
