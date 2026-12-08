/**
 * 新しい版の案内（依頼書 .sdd/orca-features の候補 3。Orca の更新の案内を参考に、読む側だけを作る）。
 *
 * 配布の正本は配布用リポジトリ（RELEASE_REPO）の GitHub Releases（配布の install.sh も releases/latest を読む）。
 * ここは「最新の版を読んで、今の版より新しければ知らせる」だけで、ダウンロード・入れ替えはしない
 * （署名が ad-hoc なので自動の入れ替えは使えない。利用者が配布ページから入れ直す）。
 *
 * 確かめるのは有料版の Mac アプリ（desktop/main.cjs が HARNESS_APP_VERSION を渡し、有料の部品が読み込めている）だけ。
 * ソースから動かしている時と、OSS 版（無料）の Mac アプリでは確かめない（2026-11-28 司令塔の判断）。
 * 内部の版（package.json の 0.1.0 のまま）も確かめない（公開の版と比べると常に「古い」になるため）。
 * HARNESS_UPDATE_CHECK=0 で止める。試験・確かめ用に HARNESS_UPDATE_FEED で読む先を差し替え、HARNESS_UPDATE_CHECK=1 で内部の版でも確かめる。
 * 通信できない・形が違う時は黙る（state: 'unknown'）。
 */
import appPackage from '../../package.json';

export const RELEASE_REPO = 'takicoach/harness-editor-download';
export const RELEASE_FEED = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;
export const RELEASE_PAGE_PREFIX = `https://github.com/${RELEASE_REPO}/releases/`;
/** 内部の版（公開の時に書き換わる前の package.json の版）。 */
export const INTERNAL_VERSION = '0.1.0';

export type AppUpdateState = 'none' | 'available' | 'internal' | 'source' | 'free' | 'disabled' | 'unknown';
export interface AppUpdateStatus {
  state: AppUpdateState;
  current: string;
  /** 最新の版（state が none / available の時）。 */
  latest?: string;
  /** 配布ページ（available の時。GitHub の配布ページの中だけ）。 */
  url?: string;
  /** 最後に確かめた時刻（ISO）。 */
  checkedAt?: string;
}

/** "v0.8.5" / "0.8.5" を数の並びにする。読めなければ null。 */
export function parseVersion(text: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? match.slice(1, 4).map(Number) : null;
}

export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

/** GitHub の最新の配布の答えから、版と配布ページを取り出す。下書き・試作の版、配布ページの外を指す URL は捨てる。 */
export function readRelease(body: unknown): { version: string; url: string } | null {
  const release = body as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown } | null;
  if (!release || typeof release.tag_name !== 'string' || release.draft === true || release.prerelease === true) return null;
  const parsed = parseVersion(release.tag_name);
  if (!parsed) return null;
  const url = typeof release.html_url === 'string' && release.html_url.startsWith(RELEASE_PAGE_PREFIX) ? release.html_url : `${RELEASE_PAGE_PREFIX}latest`;
  return { version: parsed.join('.'), url };
}

export interface AppUpdateDeps {
  current: string;
  env?: NodeJS.ProcessEnv;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => Date;
  timeoutMs?: number;
  /** 有料版か（有料の部品が読み込めているか）。無料版では確かめない。 */
  isPaidEdition?: () => boolean | Promise<boolean>;
}

export class AppUpdateChecker {
  private status: AppUpdateStatus;
  private inflight: Promise<AppUpdateStatus> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private holders = 0;

  constructor(private readonly deps: AppUpdateDeps) {
    this.status = { state: this.mode() === 'skip' ? this.skipState() : 'unknown', current: deps.current };
  }

  private get env(): NodeJS.ProcessEnv { return this.deps.env ?? process.env; }

  private mode(): 'check' | 'skip' {
    const flag = this.env.HARNESS_UPDATE_CHECK;
    if (flag === '0') return 'skip';
    if (flag === '1') return 'check';
    return !this.env.HARNESS_APP_VERSION || this.deps.current === INTERNAL_VERSION ? 'skip' : 'check';
  }

  private skipState(): AppUpdateState {
    if (this.env.HARNESS_UPDATE_CHECK === '0') return 'disabled';
    return this.env.HARNESS_APP_VERSION ? 'internal' : 'source';
  }

  current(): AppUpdateStatus { return this.status; }

  /** 1 回確かめる（同時に呼ばれたら同じ結果を待つ）。 */
  check(): Promise<AppUpdateStatus> {
    if (this.mode() === 'skip') return Promise.resolve(this.status);
    this.inflight ??= (async () => {
      if (this.env.HARNESS_UPDATE_CHECK !== '1' && this.deps.isPaidEdition && !await Promise.resolve(this.deps.isPaidEdition()).catch(() => false)) {
        this.status = { state: 'free', current: this.deps.current };
        return this.status;
      }
      return this.read();
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async read(): Promise<AppUpdateStatus> {
    const doFetch = this.deps.fetch ?? fetch;
    const checkedAt = (this.deps.now?.() ?? new Date()).toISOString();
    try {
      const response = await doFetch(this.env.HARNESS_UPDATE_FEED ?? RELEASE_FEED, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'harness-editor-update-check' },
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? 10_000),
      });
      const release = response.ok ? readRelease(await response.json()) : null;
      if (!release) this.status = { state: 'unknown', current: this.deps.current, checkedAt };
      else if (isNewer(release.version, this.deps.current)) this.status = { state: 'available', current: this.deps.current, latest: release.version, url: release.url, checkedAt };
      else this.status = { state: 'none', current: this.deps.current, latest: release.version, checkedAt };
    } catch {
      // 通信できない（オフライン・時間切れ）時は前の結果を残す。初回なら unknown のまま。
      this.status = { ...this.status, checkedAt };
    }
    return this.status;
  }

  /**
   * 起動の少し後に 1 回、その後は一定の間隔で確かめる。返す関数で手放す（Vite の再起動で古いサーバーの終了が新しい方より後に来るので持ち手を数える）。
   */
  hold(options: { firstDelayMs?: number; intervalMs?: number } = {}): () => void {
    this.holders += 1;
    if (!this.timer && this.mode() === 'check') {
      const interval = options.intervalMs ?? 6 * 60 * 60 * 1000;
      const run = (delay: number) => {
        this.timer = setTimeout(() => { void this.check().finally(() => { if (this.holders > 0) run(interval); }); }, delay);
        this.timer.unref?.();
      };
      run(options.firstDelayMs ?? 30_000);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holders -= 1;
      if (this.holders > 0 || !this.timer) return;
      clearTimeout(this.timer);
      this.timer = null;
    };
  }
}

let shared: AppUpdateChecker | null = null;
/** サーバーで 1 つだけ持つ確かめ役（今の版は起動時の環境から決める）。 */
export function appUpdate(): AppUpdateChecker {
  shared ??= new AppUpdateChecker({ current: process.env.HARNESS_APP_VERSION || appPackage.version,
    // 有料の部品（.prproj の書き出し）が読み込めているか。読み込みの副作用を試験へ持ち込まないよう、確かめる時に読む。
    isPaidEdition: async () => (await import('./optionalNativeParts')).projectExportPrprojAvailable() });
  return shared;
}
