/**
 * Chrome（書き出し用）の導入を、AI の準備の画面から裏で流すための仕事（エディタ全体で 1 本）。
 * 中身は setup と同じ installNativeChrome（入れて・確かめて・確かめに通ってから置き換える）。
 * Mac のアプリは Chrome を同梱しているので、これが動くのは主に ZIP 版で setup が入れ損ねた時。
 */
import { installNativeChrome, type NativeChromeInstallOptions } from '../installNativeChrome';

export interface ChromeInstallStatus {
  phase: 'idle' | 'installing' | 'done' | 'failed';
  error?: string;
}
type Install = (options: NativeChromeInstallOptions) => Promise<{ bin: string; installed: boolean }>;

export function createChromeInstallJob(install: Install = options => installNativeChrome(options)) {
  let status: ChromeInstallStatus = { phase: 'idle' };
  let controller: AbortController | null = null;
  return {
    start(editorRoot: string): { ok: true } | { ok: false; error: string } {
      if (status.phase === 'installing') return { ok: false, error: '導入は既に実行中です' };
      const current = new AbortController();
      controller = current;
      status = { phase: 'installing' };
      void install({ editorRoot, signal: current.signal }).then(
        () => { if (controller === current) status = { phase: 'done' }; },
        (error: unknown) => { if (controller === current) status = { phase: 'failed', error: error instanceof Error ? error.message : String(error) }; },
      );
      return { ok: true };
    },
    status(): ChromeInstallStatus { return { ...status }; },
    /** サーバーが閉じる時に、ダウンロードと展開を止める（installNativeChrome は中断でも今の版を壊さない）。 */
    stop(): void { controller?.abort(); },
  };
}

export const chromeInstallJob = createChromeInstallJob();
