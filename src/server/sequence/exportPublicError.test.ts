import { describe, expect, it } from 'vitest';
import { exportPublicError, publicExportJob } from './exportPublicError';

describe('export messages sent to the editor', () => {
  it('keeps Japanese guidance after a Playwright error prefix without exposing diagnostics', () => {
    const guidance = '映像の復号がタイムアウトしました。再試行してください';
    expect(exportPublicError(`frame.evaluate: Error: ${guidance}\n    at /tmp/editor-fixture/project/private.ts`))
      .toBe(guidance);
    expect(exportPublicError(`frame.evaluate: Error: ${guidance}: '/private/project/take.mov'`))
      .toBe(`${guidance}（take.mov）。`);
    expect(exportPublicError('page.evaluate: Error: MP4 の書き出しを再試行してください'))
      .toBe('MP4 の書き出しを再試行してください');
  });

  it('keeps a filename from a quoted missing path without exposing its folder or exception code', () => {
    expect(exportPublicError("Error: ENOENT: no such file or directory, open '/private/tmp/editor-fixture/My Work/take 1.mov'"))
      .toBe('ファイルが見つかりません（take 1.mov）。');
    expect(exportPublicError("ENOENT: open 'C:\\Media\\EditorFixture\\My Work\\take 1.mov'"))
      .toBe('ファイルが見つかりません（take 1.mov）。');
  });

  it('drops the diagnostic portion of browser, FFmpeg and filesystem messages', () => {
    expect(exportPublicError('書き出し用の描画画面でエラーが起きました: TypeError: failed\n    at /tmp/editor-fixture/project/private.ts'))
      .toBe('書き出し用の描画画面でエラーが起きました。');
    expect(exportPublicError('動画の符号化に失敗しました: /Volumes/client archive/project/render.mp4: Permission denied'))
      .toBe('ファイルを開く権限がありません。');
    expect(exportPublicError('file:///private/tmp/editor-fixture/Documents/private.mov'))
      .toBe('書き出しに必要なファイルや処理を確認できませんでした（private.mov）。');
    expect(exportPublicError('書き出し結果の記録を保存できません: Error: ENOSPC, write'))
      .toBe('保存先の空き容量が足りません。');
    expect(exportPublicError('この ffmpeg には ProRes（prores_ks）エンコーダがありません'))
      .toBe('この ffmpeg には ProRes（prores_ks）エンコーダがありません');
  });

  it.each([
    '保存先は~/private/project/take.mov',
    '保存先は./private/project/take.mov',
    '素材は/tmp/editor-fixture/private/take.mov',
    '素材は「/編集者/案件/take.mov」',
    String.raw`素材はC:\Media\EditorFixture\private\take.mov`,
    '素材はfile:///tmp/editor-fixture/private/take.mov',
    String.raw`素材は\\server\share\private\take.mov`,
    String.raw`素材は\Media\EditorFixture\private\take.mov`,
  ])('gives the filename from %s without returning the directory', message => {
    expect(exportPublicError(message)).toBe('書き出しに必要なファイルや処理を確認できませんでした（take.mov）。');
  });

  it('keeps filenames with spaces from quoted relative and drive-less paths', () => {
    expect(exportPublicError("ENOENT: open '~/private/video/first take.mov'"))
      .toBe('ファイルが見つかりません（first take.mov）。');
    expect(exportPublicError(String.raw`EACCES: open '\Media\EditorFixture\private\second take.mov'`))
      .toBe('ファイルを開く権限がありません（second take.mov）。');
  });

  it.each([
    '音声のオン/オフを確認してください。',
    '縦/横の向きを選んでください',
    '「a.mov」/「b.mov」です',
    'EDL ファイルを選び直してください。',
    'EDL: ファイルの内容を確認してください。',
    '素材「TrialError.mov」を確認してください。',
    'Error という名前の素材を確認してください。',
  ])('keeps editor guidance about %s', message => {
    expect(exportPublicError(message)).toBe(message);
  });

  it('sanitizes restored job responses while retaining the original local record', () => {
    const stored = { phase: 'failed', error: "TypeError: requires access to '/tmp/editor-fixture/private'" };
    expect(publicExportJob(stored)).toEqual({
      phase: 'failed', error: '書き出しに必要なファイルや処理を確認できませんでした。',
    });
    expect(stored.error).toContain('/tmp/editor-fixture/private');
    expect(publicExportJob({ phase: 'complete' })).toEqual({ phase: 'complete' });
  });
});
