import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isValidVersionName, legacyManagedBin, managedBin, managedRuntimeDir, managedToolRoot, managedVersionDir,
  pruneVersions, readCurrent, readUpdateCheck, removeVersionDir, writeCurrent, writeUpdateCheck,
} from './managedTools';

let editorDir: string;
beforeEach(() => {
  editorDir = mkdtempSync(join(tmpdir(), 'sme-managed-'));
  // 開発機のシェルに設定があっても、試験は一時フォルダの中だけを見る。
  vi.stubEnv('HARNESS_MANAGED_AI_DIR', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(editorDir, { recursive: true, force: true });
});

describe('管理フォルダの形', () => {
  it('道具ごと・版ごとのフォルダ', () => {
    const base = join(editorDir, '.claude-runtime');
    expect(managedRuntimeDir(editorDir)).toBe(base);
    expect(managedToolRoot(editorDir, 'codex')).toBe(join(base, 'codex'));
    expect(managedVersionDir(editorDir, 'claude', '2.1.230')).toBe(join(base, 'claude', '2.1.230'));
  });

  it('Mac のアプリは HARNESS_MANAGED_AI_DIR を使う（アプリの外に置く）', () => {
    vi.stubEnv('HARNESS_MANAGED_AI_DIR', '/Users/x/Library/Application Support/Harness Editor/ai-tools');
    expect(managedToolRoot('/Applications/Harness Editor.app/Contents/Resources/runtime', 'claude'))
      .toBe('/Users/x/Library/Application Support/Harness Editor/ai-tools/claude');
  });

  it('実行ファイルの場所（Windows は .cmd）', () => {
    expect(managedBin('/m/claude/2.1.230', 'claude', 'darwin')).toBe(join('/m/claude/2.1.230', 'node_modules', '.bin', 'claude'));
    expect(managedBin('/m/codex/0.150.0', 'codex', 'win32')).toBe(join('/m/codex/0.150.0', 'node_modules', '.bin', 'codex.cmd'));
  });

  it('旧の共用の置き場（今の利用者の Claude Code がある場所）', () => {
    expect(legacyManagedBin(editorDir, 'claude', 'darwin')).toBe(join(editorDir, '.claude-runtime', 'node_modules', '.bin', 'claude'));
    expect(legacyManagedBin(editorDir, 'claude', 'win32')).toBe(join(editorDir, '.claude-runtime', 'node_modules', '.bin', 'claude.cmd'));
  });
});

describe('版の名前', () => {
  it('決まった形だけを受ける', () => {
    for (const ok of ['2.1.220', '0.145.0', '1.0.0-beta.1', '1.2.3+build.5']) expect(isValidVersionName(ok)).toBe(true);
    for (const bad of ['', '..', '../1.2.3', '1.2.3/..', '1.2.3\\x', '1.2', 'v1.2.3', '1.2.3..', '1.2.3/../../etc', ' 1.2.3', 'current.json']) {
      expect(isValidVersionName(bad)).toBe(false);
    }
  });

  it('版の名前でない入力はフォルダにしない（投げる）', () => {
    expect(() => managedVersionDir(editorDir, 'claude', '../../etc')).toThrow();
    expect(() => writeCurrent(editorDir, 'claude', '..')).toThrow();
    expect(() => removeVersionDir(editorDir, 'claude', '../x')).toThrow();
  });
});

describe('今の版（current.json）', () => {
  it('無い時は null', () => {
    expect(readCurrent(editorDir, 'claude')).toBeNull();
  });

  it('壊れている・形が違う時は null（投げない）', () => {
    const root = managedToolRoot(editorDir, 'claude');
    mkdirSync(root, { recursive: true });
    for (const text of ['{', '[]', 'null', '{"version":"../x","previous":null,"verifiedAt":"t"}', '{"version":"1.2.3","previous":"..","verifiedAt":"t"}', '{"version":"1.2.3","previous":null}']) {
      writeFileSync(join(root, 'current.json'), text);
      expect(readCurrent(editorDir, 'claude')).toBeNull();
    }
  });

  it('書くと読める。新しい版を書くと前の版が previous へ送られる', () => {
    const t1 = new Date('2026-11-17T01:00:00Z'), t2 = new Date('2026-11-18T01:00:00Z');
    writeCurrent(editorDir, 'claude', '2.1.230', t1);
    expect(readCurrent(editorDir, 'claude')).toEqual({ version: '2.1.230', previous: null, verifiedAt: t1.toISOString() });
    writeCurrent(editorDir, 'claude', '2.1.240', t2);
    expect(readCurrent(editorDir, 'claude')).toEqual({ version: '2.1.240', previous: '2.1.230', verifiedAt: t2.toISOString() });
  });

  it('同じ版を書いても previous は変えない', () => {
    writeCurrent(editorDir, 'codex', '0.150.0');
    writeCurrent(editorDir, 'codex', '0.151.0');
    writeCurrent(editorDir, 'codex', '0.151.0');
    expect(readCurrent(editorDir, 'codex')?.previous).toBe('0.150.0');
  });

  it('一時ファイルを残さない（書いてから名前を変える）', () => {
    writeCurrent(editorDir, 'codex', '0.150.0');
    expect(readdirSync(managedToolRoot(editorDir, 'codex'))).toEqual(['current.json']);
    expect(JSON.parse(readFileSync(join(managedToolRoot(editorDir, 'codex'), 'current.json'), 'utf8')).version).toBe('0.150.0');
  });

  it('道具ごとに別（claude と codex が混ざらない）', () => {
    writeCurrent(editorDir, 'claude', '2.1.230');
    expect(readCurrent(editorDir, 'codex')).toBeNull();
  });
});

describe('古い版の片付け', () => {
  function makeVersion(version: string): string {
    const dir = managedVersionDir(editorDir, 'claude', version);
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    return dir;
  }

  it('今の版と previous だけを残し、消した版を返す。版の名前でないフォルダには触らない', () => {
    for (const v of ['2.1.220', '2.1.230', '2.1.240', '2.1.250']) makeVersion(v);
    const other = join(managedToolRoot(editorDir, 'claude'), 'notes');
    mkdirSync(other);
    writeCurrent(editorDir, 'claude', '2.1.240');
    writeCurrent(editorDir, 'claude', '2.1.250');
    expect(pruneVersions(editorDir, 'claude').sort()).toEqual(['2.1.220', '2.1.230']);
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.240'))).toBe(true);
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.250'))).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(managedToolRoot(editorDir, 'claude'), 'current.json'))).toBe(true);
  });

  it('今の版が分からない時は何も消さない', () => {
    makeVersion('2.1.220');
    expect(pruneVersions(editorDir, 'claude')).toEqual([]);
    expect(existsSync(managedVersionDir(editorDir, 'claude', '2.1.220'))).toBe(true);
  });

  it('版の名前のリンクはたどらない（管理フォルダの外を消さない）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-managed-outside-'));
    try {
      writeFileSync(join(outside, 'keep.txt'), 'x');
      makeVersion('2.1.250');
      writeCurrent(editorDir, 'claude', '2.1.250');
      symlinkSync(outside, join(managedToolRoot(editorDir, 'claude'), '2.1.100'));
      pruneVersions(editorDir, 'claude');
      expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it('道具のフォルダが無ければ空', () => {
    expect(pruneVersions(editorDir, 'codex')).toEqual([]);
  });
});

describe('版のフォルダを消す', () => {
  it('管理フォルダの中の版のフォルダだけを消す', () => {
    const dir = managedVersionDir(editorDir, 'codex', '0.150.0');
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    removeVersionDir(editorDir, 'codex', '0.150.0');
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(managedToolRoot(editorDir, 'codex'))).toBe(true);
  });

  it('無ければ何もしない', () => {
    expect(() => removeVersionDir(editorDir, 'codex', '0.150.0')).not.toThrow();
  });

  it('道具のフォルダがリンクなら消さない（外を指しているかもしれない）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-managed-outside-'));
    try {
      mkdirSync(join(outside, '0.150.0'));
      mkdirSync(managedRuntimeDir(editorDir), { recursive: true });
      symlinkSync(outside, managedToolRoot(editorDir, 'codex'));
      expect(() => removeVersionDir(editorDir, 'codex', '0.150.0')).toThrow();
      expect(existsSync(join(outside, '0.150.0'))).toBe(true);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });
});

describe('更新の確認の時刻', () => {
  const at = new Date('2026-11-17T03:00:00.000Z');

  it('書いた時刻を読み返す。置き場所は道具のフォルダの update-check.json', () => {
    writeUpdateCheck(editorDir, 'codex', at);
    expect(readUpdateCheck(editorDir, 'codex')?.toISOString()).toBe(at.toISOString());
    expect(existsSync(join(managedToolRoot(editorDir, 'codex'), 'update-check.json'))).toBe(true);
    // 別の道具の記録とは混ざらない。
    expect(readUpdateCheck(editorDir, 'claude')).toBeNull();
  });

  it('無い・壊れている・形が違う時は null', () => {
    expect(readUpdateCheck(editorDir, 'claude')).toBeNull();
    const root = managedToolRoot(editorDir, 'claude');
    mkdirSync(root, { recursive: true });
    for (const bad of ['{', 'null', '[]', '{"checkedAt":5}', '{"checkedAt":"きのう"}', '{}']) {
      writeFileSync(join(root, 'update-check.json'), bad);
      expect(readUpdateCheck(editorDir, 'claude')).toBeNull();
    }
  });

  it('道具のフォルダの外へ書かない（一時ファイルも残さない）', () => {
    writeUpdateCheck(editorDir, 'claude', at);
    expect(readdirSync(managedRuntimeDir(editorDir))).toEqual(['claude']);
    expect(readdirSync(managedToolRoot(editorDir, 'claude'))).toEqual(['update-check.json']);
    expect(JSON.parse(readFileSync(join(managedToolRoot(editorDir, 'claude'), 'update-check.json'), 'utf8'))).toEqual({ checkedAt: at.toISOString() });
  });

  it('道具のフォルダがリンクなら書かない（外を指しているかもしれない）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-managed-outside-'));
    try {
      mkdirSync(managedRuntimeDir(editorDir), { recursive: true });
      symlinkSync(outside, managedToolRoot(editorDir, 'claude'));
      expect(() => writeUpdateCheck(editorDir, 'claude', at)).toThrow();
      expect(readdirSync(outside)).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });
});
