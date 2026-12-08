import { describe, it, expect } from 'vitest';
import { quoteForCmdShell, spawnPlan } from './spawnShell';

describe('quoteForCmdShell', () => {
  it('空白を含む引数を quote する（例: C:\\Users\\x\\My Videos）', () => {
    expect(quoteForCmdShell(['C:\\Users\\x\\My Videos\\out\\a.mp4'])).toEqual(['"C:\\Users\\x\\My Videos\\out\\a.mp4"']);
  });

  it('cmd 予約文字（& ( ) % 等）を含む空白なしパスも quote する', () => {
    expect(quoteForCmdShell(['C:\\pj\\R&D\\out\\a.mp4'])).toEqual(['"C:\\pj\\R&D\\out\\a.mp4"']);
    expect(quoteForCmdShell(['C:\\pj\\swing(2026)\\a.mp4'])).toEqual(['"C:\\pj\\swing(2026)\\a.mp4"']);
    expect(quoteForCmdShell(['C:\\pj\\50%off\\a.mp4'])).toEqual(['"C:\\pj\\50%off\\a.mp4"']);
    expect(quoteForCmdShell(['a^b', 'c|d', 'e<f>g', 'h!i', 'j;k', 'l=m'])).toEqual([
      '"a^b"', '"c|d"', '"e<f>g"', '"h!i"', '"j;k"', '"l=m"',
    ]);
  });

  it('安全な引数はそのまま通す', () => {
    expect(quoteForCmdShell(['remotion', 'render', 'MainVideo', 'C:\\pj\\out\\a.mp4'])).toEqual([
      'remotion', 'render', 'MainVideo', 'C:\\pj\\out\\a.mp4',
    ]);
  });
});

describe('spawnPlan', () => {
  it('Windows: 空白を含む実行ファイルのパスも quote する（管理フォルダの道具の起動の確かめ）', () => {
    const bin = 'C:\\Media\\EditorFixture Doe\\AppData\\Roaming\\Harness Editor\\ai-tools\\codex\\0.169.0\\node_modules\\.bin\\codex.cmd';
    expect(spawnPlan(bin, ['--version'], 'win32')).toEqual({ file: `"${bin}"`, args: ['--version'], shell: true, detached: false });
  });
  it('Windows: npm.cmd のような素の名前はそのまま', () => {
    expect(spawnPlan('npm.cmd', ['view', '@openai/codex', 'version'], 'win32')).toEqual({ file: 'npm.cmd', args: ['view', '@openai/codex', 'version'], shell: true, detached: false });
  });
  it('POSIX: shell を通さないので quote しない（空白入りのパスもそのまま渡る）', () => {
    const bin = '/Users/x/Library/Application Support/Harness Editor/ai-tools/claude/2.1.326/node_modules/.bin/claude';
    expect(spawnPlan(bin, ['--help'], 'darwin')).toEqual({ file: bin, args: ['--help'], shell: false, detached: true });
  });
});
