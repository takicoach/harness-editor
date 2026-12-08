// 保存ロックの本体（素の JavaScript）。saveLock.ts（同じスレッドで同期に使う各ストア）と、saveLockWorker.mjs（形式移行の写しが
// 別のスレッドで鍵を取る・外す）の両方が読む。Worker は TypeScript を読めない（配布版は tsx を使わない）ので、ここは .mjs にする。
// 型は saveLockCore.d.mts。
import { randomUUID } from 'node:crypto';
import { closeSync, constants as fsConstants, copyFileSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';

/** 保存は数十ミリ秒。pid が生きていてもこれより古いロックは持ち主不在とみなす。 */
export const LOCK_MAX_AGE_MS = 5 * 60_000;
/** 持ち主の無いロックでも、中身が読めなければこの時間は尊重する（書きかけの可能性）。 */
const UNREADABLE_LOCK_GRACE_MS = 30_000;
/**
 * 鍵のファイル（中身・時刻）の読み取りが、無い（ENOENT）以外の理由で失敗した。中身が空・壊れた鍵（書きかけ）とは分け、
 * 回収の判断に使わない（生きている持ち主の鍵を「読めない古い鍵」とみなして回収すると、保存が重なる）。
 */
const UNREADABLE = 'unreadable';
/** os.uptime() は秒単位で丸まることがあるので、起動の時刻をこの分だけ早めに見る（起動の直後に作ったロックを起動前と誤らない）。 */
const BOOT_TIME_SLACK_MS = 2_000;
/**
 * 今回の起動の時刻（ms）。これより前に作られたロックの pid は、再起動の後に別のプロセスへ使い回されているかもしれない。
 * 権限の制限で os.uptime() が投げる（EPERM 等）環境では null を返し、起動前の判定だけを省く（pid の生存と古さの判定は続ける）。
 * その環境では、再起動の後に pid が生きている別のプロセスへ使い回された鍵の回収が、maxAgeMs（既定 5 分・写しの鍵は 30 分）まで遅れる。
 * @returns {number | null}
 */
const bootTime = () => {
  try { return Date.now() - uptime() * 1000 - BOOT_TIME_SLACK_MS; } catch { return null; }
};

/** @param {number} pid */
export function saveProcessAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === 'EPERM'; }
}

/**
 * pid の持ち主が、startedAtMs に始めた処理をまだ続けているかもしれないか（pid が生きていて、今回の起動より前ではない）。
 * 時刻が無い・起動時刻が取れない時は、pid が生きていれば続けているとみる（取り違えても待つ側に倒す）。
 * @param {number} pid @param {number | null} startedAtMs
 */
export function ownerMayStillRun(pid, startedAtMs) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !saveProcessAlive(pid)) return false;
  const boot = startedAtMs === null ? null : bootTime();
  return !(startedAtMs !== null && boot !== null && startedAtMs < boot);
}

/**
 * 保存ファイルの排他ロック（`<name>.save.lock`）。動画・スライド・サムネの各ストアが同じ判定を使う。
 * ロックには pid・時刻・nonce を書く。解除と回収は nonce で持ち主を確かめる。
 * 落ちたプロセスが残したロックは「pid が死んでいる」か「生きていても保存 1 回の想定を大きく超えて古い」ときだけ回収する
 * （pid の再利用・EPERM 対策）。古さの上限は options.maxAgeMs で延ばせる。今回の起動より前に作られたロックは、pid が生きていても
 * 回収する（再起動の後の pid の使い回し）。回収は退避リネームで行い、その間に他者が新しいロックを作っていたら元へ戻す（戻せなくても他者のロックは消さない）。
 * 取れない時は busy() の誤りを投げる（呼び手が種類を決める）。
 */
export class SaveLockCore {
  /** @param {string} file @param {() => Error} busy @param {{ maxAgeMs?: number }} [options] */
  constructor(file, busy, options = {}) {
    this.file = file;
    this.busy = busy;
    this.maxAgeMs = options.maxAgeMs ?? LOCK_MAX_AGE_MS;
  }
  acquire() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const nonce = randomUUID();
      try {
        const fd = openSync(this.file, 'wx', 0o600);
        try { writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce })); }
        catch (error) {
          // 作ったばかりの空のロックを残すと、しばらく他の保存を止める。fd を閉じてロックを片付けてから失敗を返す。
          try { closeSync(fd); } catch { /* 無視 */ }
          try { unlinkSync(this.file); } catch { /* 既に無い */ }
          throw error;
        }
        return { fd, nonce };
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
        if (attempt > 0 || !this.reclaimStale()) break;
      }
    }
    throw this.busy();
  }
  /** @param {string} nonce */
  owns(nonce) { const lock = this.read(); return lock !== 'missing' && lock !== UNREADABLE && lock.nonce === nonce; }
  /**
   * 自分の nonce のときだけ消す。回収されて他者の新しいロックになっていたら触らない。
   * 読み直しても中身が読めない（I/O の失敗）時は消さない: 持ち主を確かめられず、回収された後の他者の鍵かもしれない。
   * 残った自分の鍵は、更新時刻の古さ（maxAgeMs）で後の取得が回収する。 @param {string} nonce
   */
  release(nonce) {
    // 外す時だけ、読めなければ 1 回読み直す（同期・待たない）。1 回の失敗で自分の鍵を maxAgeMs まで残さない。
    let lock = this.read();
    if (lock === UNREADABLE) lock = this.read();
    if (lock === 'missing' || lock === UNREADABLE || lock.nonce !== nonce) return;
    try { unlinkSync(this.file); } catch { /* 既に無い */ }
  }
  /** 鍵の中身。無ければ 'missing'、読み取りの I/O の失敗は UNREADABLE、中身が空・壊れていれば全部 null（書きかけ）。 */
  read(file = this.file) {
    let raw;
    try { raw = readFileSync(file, 'utf8'); } catch (error) { return error?.code === 'ENOENT' ? 'missing' : UNREADABLE; }
    try {
      const value = JSON.parse(raw);
      const started = typeof value?.startedAt === 'string' ? Date.parse(value.startedAt) : NaN;
      return { pid: Number.isSafeInteger(value?.pid) ? value.pid : null, startedAt: Number.isFinite(started) ? started : null,
        nonce: typeof value?.nonce === 'string' ? value.nonce : null };
    } catch { return { pid: null, startedAt: null, nonce: null }; }
  }
  reclaimStale() {
    const judged = this.read();
    if (judged === 'missing') return true;
    if (judged === UNREADABLE) return this.reclaimUnreadable();
    if (judged.pid !== null && judged.pid > 0) {
      // pid が生きていても古すぎれば持ち主不在（再利用・EPERM）。時刻が読めなければ mtime で見る。
      // 今回の起動より前に作られたロックも持ち主不在（再起動の後の pid の使い回し。maxAgeMs の長いロックでも回収する）。
      const age = judged.startedAt === null ? this.mtimeAge() : Date.now() - judged.startedAt;
      if (age === UNREADABLE) return false;
      const boot = age === null ? null : bootTime();
      const beforeBoot = age !== null && boot !== null && Date.now() - age < boot;
      if (saveProcessAlive(judged.pid) && age !== null && age < this.maxAgeMs && !beforeBoot) return false;
    } else {
      const age = this.mtimeAge();
      if (age === UNREADABLE) return false;
      if (age !== null && age < UNREADABLE_LOCK_GRACE_MS) return false;
    }
    const moved = `${this.file}.stale-${randomUUID()}`;
    try { renameSync(this.file, moved); }
    catch (error) { if (error?.code === 'ENOENT') return true; throw error; }
    // 判定から rename までに他者が新しいロックを作っていたら、動かしてしまったので元へ戻す（link は上書きしない）。
    const taken = this.read(moved);
    // 動かした物が読めない時も、他者の鍵かもしれないので戻す。
    if (taken === UNREADABLE || (taken !== 'missing' && taken.nonce !== judged.nonce)) { this.putBack(moved); return false; }
    try { unlinkSync(moved); } catch { /* 無視 */ }
    return true;
  }
  /**
   * 中身が読めないまま（別の OS ユーザーの 0600 の鍵の EACCES・場所がフォルダの EISDIR・そのファイルだけの EIO）の鍵。
   * 更新時刻が取れて maxAgeMs より古ければ回収する（中身の読める鍵が maxAgeMs を超えたら持ち主が生きていても回収するのと同じ）。
   * 更新時刻も取れなければ回収しない。退避した物が判定した物と同じ実体（dev・ino）でなければ元へ戻す。
   */
  reclaimUnreadable() {
    let before;
    try { before = statSync(this.file); }
    catch (error) { return error?.code === 'ENOENT'; }
    if (Date.now() - before.mtimeMs < this.maxAgeMs) return false;
    const moved = `${this.file}.stale-${randomUUID()}`;
    try { renameSync(this.file, moved); }
    catch (error) { if (error?.code === 'ENOENT') return true; throw error; }
    let after;
    try { after = statSync(moved); } catch { after = undefined; }
    // ino は消した直後に作ると同じ番号が付くドライブがあるので、更新時刻も比べる（判定した鍵は maxAgeMs より古く、新しい鍵は今の時刻）。
    if (!after || after.dev !== before.dev || after.ino !== before.ino || after.mtimeMs !== before.mtimeMs) { this.putBack(moved); return false; }
    // フォルダだった時は中を消さずに退避したまま残す（鍵の場所に置かれた物の中身を消さない）。
    if (!after.isDirectory()) { try { unlinkSync(moved); } catch { /* 無視 */ } }
    return true;
  }
  /**
   * 入れ違いで退避してしまった他者の鍵を元の名前へ戻す。link（上書きしない）で戻せたら退避した名前だけを消す。
   * link が使えない（exFAT などの EPERM・ENOTSUP）時は、上書きしない写し（COPYFILE_EXCL）で元の名前へ同じ中身を作り、
   * 作れた時だけ退避した名前を消す（rename は上書きするので使わない）。元の名前に別の鍵がある・写せない時は、
   * 退避した物を消さずにそのまま残す。
   * @param {string} moved
   */
  putBack(moved) {
    try { linkSync(moved, this.file); }
    catch {
      try { copyFileSync(moved, this.file, fsConstants.COPYFILE_EXCL); } catch { return; /* 戻せなければ退避した名前のまま残す */ }
    }
    try { unlinkSync(moved); } catch { /* 無視 */ }
  }
  /** 鍵の更新時刻からの経過。無ければ null（直後の退避が ENOENT で回収済みとする）、ほかの読み取りの失敗は UNREADABLE。 */
  mtimeAge() { try { return Date.now() - statSync(this.file).mtimeMs; } catch (error) { return error?.code === 'ENOENT' ? null : UNREADABLE; } }
}
