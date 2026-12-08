import { randomUUID } from 'node:crypto';
import { open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { SequenceDocument } from '../../core/sequence/model';
import { HttpError } from '../http';
import { saveLockThread } from '../saveLockThread';
import type { SequenceService } from './service';
import { FS_REPORT_MS, UnresponsiveFileError, fileLocationLabel, unresponsiveReadMessage, watchedFs, type FsOperation } from './fsWatch';

/** 保存形式が版 2 から版 3 に変わる前の写し。古い版のアプリは project.v2.json しか案件として読まないので、案件の一覧には出ない。 */
export const FORMAT3_COPY_NAME = 'project.v2.before-format3.json';

/** 同じ秒に中身の違う写しが重なった時に、番号を足して試す名前の数。 */
const DATED_NAME_ATTEMPTS = 9;

/** 写し全体（読み・書き・名前の付け替え・後片付け）を待つ上限。外付け HDD の回転待ち（数秒〜十数秒）より長い。 */
export const FORMAT3_COPY_LIMIT_MS = FS_REPORT_MS;

/** 写しを作る処理の鍵（`.harness/` の下）。別のプロセスが同じ案件で写しを作る間は 409 で断る。 */
export const FORMAT3_COPY_LOCK_NAME = 'format3-copy.lock';
const COPY_BUSY_MESSAGE = '別の保存が変わる前の写しを作っています。少し待ってから、もう一度保存してください。';
/**
 * 写しの鍵を、持ち主のプロセスが生きている間は回収させない長さ。写しのファイル操作が締め切りを過ぎた時は、遅れて届くまで鍵を
 * 持ち続ける（回収されると、遅れて届いた操作が後の回の写しを上書きする）ので、保存 1 回の上限（LOCK_MAX_AGE_MS・5 分）より長くとる。
 * 今回の起動より前の鍵は、この長さに関係なく SaveLock が回収する（再起動の後の pid の使い回し）。
 */
export const FORMAT3_COPY_LOCK_MAX_AGE_MS = 30 * 60_000;
/** 同じプロセスの中で、案件（実パス）ごとに写しを 1 つずつにする鎖。 */
const copying = new Map<string, Promise<void>>();
/**
 * 写しが確かでない案件（実パス）と、その時の締め切りの失敗。写しの書き込み・付け替え・削除が締め切りを過ぎると、取り消せない
 * 処理が後で届くかもしれない。届くまで鍵を持ち続け、この案件の版 3 への保存はすぐ 503 で断る（後の回の新しい写しを、遅れて
 * 届いた付け替えが上書きしない）。保存が止まるので project.v2.json は版 2 のまま。届いたら鍵を外して解く。
 */
const uncertain = new Map<string, UnresponsiveFileError>();

/** このサーバー（この部品の読み込み 1 回）の印。予約の記録として書く（調べる時に、どのサーバーが押さえたかを見分ける）。 */
const INSTANCE = randomUUID();
const RESERVATION_KEY = 'harnessFormat3CopyReservation';
/**
 * 写しの名前を押さえる時に書く印（持ち主の pid・この実体の印・時刻）。付け替えで書き終えた写しに置き換わる。
 * 中断で残った印は、調べる時の記録として残すだけで、置き場の判断には使わない（印のある名前も、中身のある写しと同じく書き換えない）。
 */
const reservationText = () => JSON.stringify({ [RESERVATION_KEY]: { pid: process.pid, instance: INSTANCE, startedAt: new Date().toISOString() } });
const COPY_FAILED = '変わる前の写しを残せなかったため、保存を止めました。保存先の空きとドライブの接続を確かめてから、もう一度保存してください。';
/** 鍵を外す前の確認が、同じフォルダの戻らない確認に阻まれて始められなかった時に、確かめ直すまでの間隔。 */
const FOLDER_RECHECK_MS = 1_000;
/**
 * 鍵を外す前の確認に最低限与える時間。写しが締め切りの間際に終わった時、残り数ミリ秒の確認では応答するドライブでも間に合わず、
 * 写しは残せたのに 503 になり、確認が落ち着くまで案件の写しを断ってしまう。
 */
const RELEASE_CHECK_FLOOR_MS = 1_000;
/**
 * 鍵の操作（別のスレッド）を待つ最低の長さ。スレッドの立ち上げ（数十ミリ秒）で、応答するドライブの鍵まで締め切りに落とさない。
 * 締め切りの残りの方が長ければ、残りまで待つ。
 */
const LOCK_THREAD_FLOOR_MS = 1_000;
const LATE = Symbol('late');
/** work を ms まで待つ。過ぎたら LATE（work は止まらず、後で決まる）。 */
const settleBy = <T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(LATE), ms);
  work.then(value => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
});
/** 自分の鍵（nonce）だけを別のスレッドで外す。外せなくても投げない（残った鍵は持ち主の pid と古さで回収される）。 */
const releaseLock = (file: string, nonce: string): Promise<void> => saveLockThread.run({ op: 'release', file, nonce }).then(
  result => { if (!result.ok) console.warn('[format3-copy] 写しの鍵を外せませんでした', result.message); },
  (error: unknown) => { console.warn('[format3-copy] 写しの鍵を外せませんでした', error); });

const unresponsiveCopy = (error: UnresponsiveFileError) => new HttpError(503, `${unresponsiveReadMessage(error.path)} ${COPY_FAILED}`, { cause: error });
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const twoDigits = (value: number) => String(value).padStart(2, '0');
/** 日時つきの写しの名前（その時の時刻で YYYYMMDD-HHmmss。2 つ目からは -2, -3 … を足す）。 */
/** datedCopyName が付ける名前。 */
const DATED_COPY_NAME = /^project\.v2\.before-format3\.\d{8}-\d{6}(?:-\d+)?\.json$/;
function datedCopyName(time: Date, attempt: number): string {
  const date = `${time.getFullYear()}${twoDigits(time.getMonth() + 1)}${twoDigits(time.getDate())}`;
  const clock = `${twoDigits(time.getHours())}${twoDigits(time.getMinutes())}${twoDigits(time.getSeconds())}`;
  return `project.v2.before-format3.${date}-${clock}${attempt === 1 ? '' : `-${attempt}`}.json`;
}

/**
 * ディスクの文書が版 2 で、これから保存する文書が版 3 の時だけ、ディスクの文書を同じフォルダへ写す。先にある写しは上書きしない。
 * 先にある写しといまの版 2 の中身が同じなら何もしない。違えば、いまの版 2 を日時つきの別名でも残す（古い写しだけが残って、戻すと後の編集が消えるのを防ぐ）。
 * 写せなければ保存を止める（確認で「写しを残す」と約束しているため）。ファイル操作はすべて非同期。
 * どの操作も limitMs の締め切りまでしか待たない。過ぎたら「ドライブが応答しません」の案内（503）で止まり、後片付けも締め切りの後は待たない。
 *
 * 写しの名前の付け方はハードリンクを使わない（exFAT の外付けドライブはハードリンクを作れない）。
 * 1. 中身を一時の名前へ書き終え、ディスクへ同期する（本体の保存 store.ts の fsync と同じ強さ）。
 * 2. 写しの名前で予約の印（持ち主の pid・実体の印・時刻）だけのファイルを 'wx' で作り、名前を押さえる（同じ名前があれば失敗するので、先にある写しを上書きしない）。
 * 3. 押さえた予約を、書き終えた一時の物で rename して置き換え、フォルダも同期する（書きかけの中身が写しの名前に出ない）。
 * 1 と 3 の同期で、保存の直後に電源が落ちても「本体は版 3・写しは空か無し」にならない（以後の保存は写しを作り直さないため）。
 * 写しの置き場では、既にある名前の中身を書き換えない。書くのは 2 の 'wx' で作る時と、3 でこの回が 2 で押さえた名前へ付け替える時だけ。
 * 2 と 3 の間で止まると予約が残る。予約の残る名前（持ち主が居ないように見えても）には置かず、日時つきの名前に置き、予約は消さない
 * （止まっていた付け替えが後で届くことがあり、使い回すと置いた写しを上書きする。持ち主の生死の判断は年齢の回収と食い違う）。
 * 3 で失敗した時に消すのは、その回が 2 で押さえた予約だけ。
 * 3 が締め切りを過ぎた時は、付け替えが後で届いたか分からないので、押さえた名前も消さない。
 *
 * 日時つきの名前に置く前に、既にある日時つきの写しに今の版 2 と同じ中身の物があれば、新しい写しを作らず、その写しの変更日を今にする
 * （確認の窓の戻し方は「変更日が一番新しい写し」を選ばせる。変えられない時は使い回さず新しい写しを置く）。
 *
 * 同じ案件の写しは 1 つずつ作る（同じプロセスは案件の実パスごとの鎖、別のプロセスは `.harness/format3-copy.lock` の保存ロック）。
 * 既にある名前を書き換えないので重なっても互いの写しは消えないが、同じ中身の写しの重複と、締め切りの数え方をそろえるために 1 つずつにする。
 * 別のプロセスが鍵を持つ時は待たずに 409。
 * 締め切り（limitMs）は前の回を待ち終えてから数え（前の回を待つ間に使い切らない）、鍵を取る前の確認・写し・外す前の確認で 1 つを共有する
 * （外す前の確認だけは、残りが短くても最低 RELEASE_CHECK_FLOOR_MS（limitMs の方が短ければ limitMs）待つ）。
 * 実パスの確認も同じ長さまでしか待たない（取れなければ 503）。鍵は本体の保存と同じ判定の保存ロックを、操作ごとの別のスレッドで
 * 取る・外す（copyUnderLock の説明）。締め切りを過ぎたら 503 で、結果が届くまでこの案件を確かでない（uncertain）とする。
 * 鍵を取る前・外す前に .harness へ締め切りつきの非同期の確認を 1 回し、応答しなければ鍵の操作に入らずに 503 で止まる
 * （外す前なら、確認が落ち着くまで鍵を持ち続ける。下の uncertain と同じ扱い）。
 * この回のファイル操作が 1 つでも締め切りを過ぎたら（後片付けの削除・ハンドルを閉じる処理を含む）、成功を返さずに 503 で止まる
 * （判定は copyUnderLock の 1 か所）。写しの書き込み・付け替え・削除が締め切りを過ぎた時は、遅れて届くまで鍵を持ち続け、その間この案件の
 * 写しはすぐ 503 で断る（uncertain）。ほかの操作の時は、フォルダの確認が落ち着くまで同じく持ち続ける。
 * 鍵は持ち主のプロセスが生きている間は 30 分まで回収させない（今回の起動より前の鍵は回収する）。
 */
export async function keepCopyBeforeFormat3(directory: string, next: Pick<SequenceDocument, 'schemaVersion'>, options: { limitMs?: number; now?: () => Date } = {}): Promise<void> {
  if (next.schemaVersion !== 3) return;
  const limitMs = options.limitMs ?? FORMAT3_COPY_LIMIT_MS;
  // 応答しないドライブで固まらないよう、実パスの確認も上限までしか待たない（鎖に固まった回を残さない）。
  const key = await watchedFs('realpath', directory, () => realpath(directory), { limitMs }).catch(error => {
    if (error instanceof UnresponsiveFileError) throw unresponsiveCopy(error);
    return directory;
  });
  const current = (copying.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => copyUnderLock(directory, key, { ...options, limitMs }));
  copying.set(key, current);
  try { await current; } finally { if (copying.get(key) === current) copying.delete(key); }
}

/** 確認の窓に見せる写しの名前を調べる時に待つ上限。過ぎたら名前なし（窓は名前を出さない文にする）。 */
const EXPECTED_NAME_LIMIT_MS = 2000;
/**
 * 版 3 への保存で、変わる前の状態が残る写しの名前を、何も書かずに調べる（確認の窓の戻し方に見せる）。
 * keepCopyBeforeFormat3 と同じ順で決める: 決まった名前がまだ無ければその名前、いまの版 2 と同じ中身の写しがあればその名前。
 * 名前がまだ決まらない時（別の中身の写し・中断跡の予約だけがあり、保存の時に日時つきの名前を付ける）と、
 * 版 2 の文書が無い・読めない・応答しない時は null。
 */
export async function expectedFormat3CopyName(directory: string, options: { limitMs?: number } = {}): Promise<string | null> {
  const folder = join(directory, '.harness'), deadline = Date.now() + (options.limitMs ?? EXPECTED_NAME_LIMIT_MS);
  const read = (path: string) => watchedFs('readFile', path, () => readFile(path, 'utf8'), { limitMs: Math.max(1, deadline - Date.now()) })
    .catch(error => { if (errorCode(error) === 'ENOENT') return null; throw error; });
  try {
    const raw = await read(join(folder, 'project.v2.json'));
    if (raw === null || (JSON.parse(raw) as { document?: { schemaVersion?: unknown } }).document?.schemaVersion !== 2) return null;
    const fixed = await read(join(folder, FORMAT3_COPY_NAME));
    if (fixed === null || fixed === raw) return FORMAT3_COPY_NAME;
    const names = await watchedFs('readdir', folder, () => readdir(folder), { limitMs: Math.max(1, deadline - Date.now()) });
    for (const name of names.filter(item => DATED_COPY_NAME.test(item)).sort().reverse()) {
      // 締め切りを過ぎたら次の読み取りを始めない。応答しない時は外の catch で止める（読めないだけの写しは飛ばす）。
      if (Date.now() >= deadline) return null;
      const text = await read(join(folder, name)).catch(error => { if (error instanceof UnresponsiveFileError) throw error; return null; });
      if (text === raw) return name;
    }
    return null;
  } catch { return null; }
}

/**
 * 鍵の操作（取る・外す）の直前に、.harness へ締め切りつきの非同期の確認（stat）を 1 回する。応答しないドライブでは鍵の操作の
 * スレッドを起こさずに断るため（止まるスレッドを増やさない）。応答すれば null。締め切りを過ぎたら、その失敗と、確認が落ち着く
 * （ドライブが応答する）時を返す。同じフォルダの確認が既に戻らずにいる時は、watchedFs が新しい確認を始めずに失敗させる
 * （作業用のスレッドを重ねてふさがない）ので、間を置いて確かめ直す。確認のほかの失敗（無い等）は、同期の操作の側に任せる。
 */
async function checkFolder(folder: string, limitMs: number): Promise<{ error: UnresponsiveFileError; settled: () => Promise<unknown> } | null> {
  let started: Promise<unknown> | undefined;
  try {
    await watchedFs('stat', folder, () => (started = stat(folder)), { limitMs });
    return null;
  } catch (error) {
    if (!(error instanceof UnresponsiveFileError)) return null;
    // 待つ時だけ確かめ直す（鍵を取る前の断りでは待たないので、確かめ直しを始めない）。
    const begun = started;
    return { error, settled: () => begun ? begun.catch(() => undefined) : recheckUntilSettled(folder, limitMs) };
  }
}

/**
 * 同じフォルダの戻らない確認に阻まれて確認を始められなかった時に、間を置いて確かめ直す。確認が通るか、始めた確認が落ち着く
 * （遅れて戻る）まで繰り返す。阻まれている間は watchedFs が新しい確認を始めないので、作業用のスレッドを重ねてふさがない。
 */
async function recheckUntilSettled(folder: string, limitMs: number): Promise<void> {
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, FOLDER_RECHECK_MS));
    let started: Promise<unknown> | undefined;
    try {
      await watchedFs('stat', folder, () => (started = stat(folder)), { limitMs });
      return;
    } catch (error) {
      if (!(error instanceof UnresponsiveFileError)) return;
      if (started) { await started.catch(() => undefined); return; }
    }
  }
}

async function copyUnderLock(directory: string, key: string, options: { limitMs?: number; now?: () => Date }): Promise<void> {
  const stuck = uncertain.get(key);
  if (stuck) throw unresponsiveCopy(stuck);
  const folder = join(directory, '.harness');
  const limitMs = options.limitMs ?? FORMAT3_COPY_LIMIT_MS;
  // 締め切りは 1 つ（取る前の確認・写し・外す前の確認で共有する）。
  const deadline = Date.now() + limitMs;
  const remainingMs = () => Math.max(1, deadline - Date.now());
  const releaseCheckMs = () => Math.max(remainingMs(), Math.min(limitMs, RELEASE_CHECK_FLOOR_MS));
  // 鍵を取る前に、ドライブが応答するかを締め切りつきで確かめる。応答しなければ鍵の操作に入らずに 503。
  // stat はカーネルが覚えている属性から答えることがあり、止まったドライブでも確認を通り抜けるが、その時は鍵の操作のスレッドが止まり、
  // 締め切りで 503 になる（下）。
  const before = await checkFolder(folder, remainingMs());
  if (before) throw unresponsiveCopy(before.error);
  // 別のプロセスとの排他は、本体の保存と同じ保存ロック（SaveLock の判定）で取る。鍵の操作は同期のファイル操作なので、
  // 操作ごとに起こす別のスレッドで行い（saveLockThread）、メインのスレッドは締め切りまでしか待たない。応答しないドライブで
  // 確認の stat がカーネルの覚えた属性で通り抜けても、止まるのはそのスレッドだけで、サーバー（ほかの案件・要求）は止まらない。
  // 取る・外すのそれぞれはスレッドの中で途中で打ち切らずに最後まで行う（非同期の鍵で、回収や外す処理が締め切りで途中から遅れて届き、
  // 他者の鍵を退避する・鍵が残るといった競合を繰り返したため）。締め切りを過ぎた時は結果が届くまでこの案件を確かでない（503）とし、
  // 遅れて取れた鍵は届いた時に外す（nonce で自分の鍵だけ）。
  const lockFile = join(folder, FORMAT3_COPY_LOCK_NAME);
  const lockWaitMs = () => Math.max(remainingMs(), LOCK_THREAD_FLOOR_MS);
  /** settled まで、この案件の写しを確かでない（すぐ 503）とする。 */
  const uncertainUntil = (settled: Promise<unknown>, error: UnresponsiveFileError) => {
    uncertain.set(key, error);
    void settled.catch(() => undefined).finally(() => { if (uncertain.get(key) === error) uncertain.delete(key); });
  };
  const acquireStarted = Date.now();
  const acquiring = saveLockThread.run({ op: 'acquire', file: lockFile, maxAgeMs: FORMAT3_COPY_LOCK_MAX_AGE_MS });
  let acquired: Awaited<typeof acquiring> | typeof LATE;
  try { acquired = await settleBy(acquiring, lockWaitMs()); }
  catch (error) { throw new HttpError(500, `${COPY_FAILED}（${fileLocationLabel(join(folder, FORMAT3_COPY_NAME))}）`, { cause: error }); }
  if (acquired === LATE) {
    const error = new UnresponsiveFileError('open', lockFile, Date.now() - acquireStarted);
    uncertainUntil(acquiring.then(result => result.ok && result.nonce ? releaseLock(lockFile, result.nonce) : undefined), error);
    throw unresponsiveCopy(error);
  }
  if (!acquired.ok) {
    if (acquired.busy) throw new HttpError(409, COPY_BUSY_MESSAGE);
    // .harness が無ければ文書も無いので写す物は無い。
    if (acquired.code === 'ENOENT') return;
    // 鍵を作れない（書き込めないフォルダ等）時も、写しを残せない時と同じ案内で保存を止める。
    throw new HttpError(500, `${COPY_FAILED}（${fileLocationLabel(join(folder, FORMAT3_COPY_NAME))}）`, { cause: new Error(acquired.message) });
  }
  const nonce = acquired.nonce ?? '';
  /** 締め切りを過ぎた操作（late）が全部届く（落ち着く）まで鍵を持ち続け、その間この案件の写しはすぐ 503 で断る。 */
  const releaseAfter = (late: Promise<unknown>[], error: UnresponsiveFileError) =>
    uncertainUntil(Promise.allSettled(late).then(() => releaseLock(lockFile, nonce)), error);
  /** この回で締め切りを過ぎたファイル操作（後片付けで握りつぶした物も含む）。landing は後で届くかもしれない名前や中身を変える操作。 */
  const stalls: { error: UnresponsiveFileError; landing?: Promise<unknown> }[] = [];
  let failure: { error: unknown } | undefined;
  try {
    await copyLocked(directory, { deadline, cleanupFloorMs: Math.min(limitMs, RELEASE_CHECK_FLOOR_MS), ...(options.now ? { now: options.now } : {}) }, (error, landing) => { stalls.push({ error, ...(landing ? { landing } : {}) }); });
  } catch (error) {
    failure = { error };
  }
  const stalled = stalls[0]?.error;
  if (stalled) {
    // 1 つでも締め切りを過ぎたら、成功を返さない（続く本体の保存は同期のファイル操作で、応答しないドライブに入るとサーバー全体が止まる）。
    // 外す前の確認は待たずに 503 を返し（応答を締め切り 2 回分に延ばさない）、遅れた名前や中身を変える操作が届くまで（無ければ
    // フォルダの確認が落ち着くまで）鍵を持ち続ける。
    const landing = stalls.flatMap(stall => stall.landing ? [stall.landing] : []);
    releaseAfter(landing.length ? landing : [checkFolder(folder, releaseCheckMs()).then(after => after?.settled())], stalled);
    throw failure?.error ?? unresponsiveCopy(stalled);
  } else {
    // 鍵を外す前も、ドライブが応答するかを締め切りつきで確かめる。応答しなければ
    // 確かめが落ち着くまで鍵を持ち続け、この案件の写しは 503 で断る。続く本体の保存（同期）に入らないよう、この回も 503 で止める。
    const after = await checkFolder(folder, releaseCheckMs());
    if (after) {
      releaseAfter([after.settled()], after.error);
      if (!failure) throw unresponsiveCopy(after.error);
    } else {
      // 外す操作も別のスレッドで、締め切りまでしか待たない。過ぎたら外し終わるまでこの案件の写しを 503 で断り、この回も 503 で止める
      // （続く本体の保存は同期の鍵を取るので、応答しないドライブに入らない）。
      const releaseStarted = Date.now();
      const releasing = releaseLock(lockFile, nonce);
      if (await settleBy(releasing, lockWaitMs()) === LATE) {
        const error = new UnresponsiveFileError('remove', lockFile, Date.now() - releaseStarted);
        uncertainUntil(releasing, error);
        if (!failure) throw unresponsiveCopy(error);
      }
    }
  }
  if (failure) throw failure.error;
}

async function copyLocked(directory: string, options: { deadline: number; cleanupFloorMs: number; now?: () => Date },
  onStall: (error: UnresponsiveFileError, landing?: Promise<unknown>) => void): Promise<void> {
  const { deadline, cleanupFloorMs } = options;
  /**
   * 締め切りつきのファイル操作。締め切りを過ぎたら、呼び手が後で握りつぶしても必ず onStall へ知らせる（呼び手はこの回を成功にしない）。
   * mutates は名前や中身を変える操作（書き込み・付け替え・削除）で、始まっていれば後で届くかもしれない処理として渡す
   * （呼び手は届くまで鍵を外さず、この案件の写しを確かでないとみる）。
   * cleanup は後片付け（一時の物・予約の削除・ハンドルを閉じる）。締め切りの残りが短くても最低 cleanupFloorMs 待つ
   * （写しが締め切りの間際に終わった時、応答するドライブの後片付けまで残り数ミリ秒で 503 にしない。外す前の確認と同じ最低限）。
   */
  const watch = <T>(operation: FsOperation, path: string, call: () => Promise<T>,
    extra: { dispose?: (late: T) => unknown; mutates?: boolean; cleanup?: boolean } = {}): Promise<T> => {
    let started: Promise<T> | undefined;
    const remaining = Math.max(1, deadline - Date.now());
    return watchedFs(operation, path, () => (started = call()), { limitMs: extra.cleanup ? Math.max(remaining, cleanupFloorMs) : remaining,
      ...(extra.dispose ? { dispose: extra.dispose } : {}) })
      .catch((error: unknown) => {
        if (error instanceof UnresponsiveFileError) onStall(error, extra.mutates ? started : undefined);
        throw error;
      });
  };
  const mutate = <T>(operation: FsOperation, path: string, call: () => Promise<T>, cleanup = false): Promise<T> => watch(operation, path, call, { mutates: true, cleanup });
  const folder = join(directory, '.harness'), file = join(folder, 'project.v2.json'), copy = join(folder, FORMAT3_COPY_NAME);
  const temporary = join(folder, `project.v2.before-format3.${randomUUID()}.tmp`);
  let temporaryLeft = false;
  /**
   * 書いた物をディスクへ届ける（FileHandle.sync）。
   * 開く・同期・閉じるのどれも締め切りまでしか待たず、遅れて開いたハンドルは閉じる。
   */
  const syncToDisk = async (path: string, flags: 'r' | 'r+') => {
    const handle = await watch('open', path, () => open(path, flags), { dispose: late => late.close() });
    try {
      await watch('writeData', path, () => handle.sync());
    } finally {
      await watch('write', path, () => handle.close(), { cleanup: true }).catch(() => undefined);
    }
  };
  /**
   * この回が 'wx' で押さえた名前を、書き終えた一時の物で置き換える。失敗したら、その予約を消す。
   */
  const replaceWithTemporary = async (target: string) => {
    try {
      await mutate('write', target, () => rename(temporary, target));
      temporaryLeft = false;
    } catch (error) {
      // 付け替えが締め切りを過ぎた時（UnresponsiveFileError）は消さない: 付け替えが後で届いたかは分からず、
      // 消すと届いた写しを消す（遅れて動く削除が、後の回の写しを消すこともある）。予約のまま残り、次の保存は日時つきの名前に置く。
      if (!(error instanceof UnresponsiveFileError)) await mutate('remove', target, () => rm(target, { force: true }), true).catch(() => undefined);
      throw error;
    }
    // 付け替えた名前もディスクへ届ける（本体の保存と同じく、Windows 以外はフォルダを同期する）。
    // 中身は書き終えているので、ここで失敗しても写しは消さない。
    // その時は保存を止め、次の保存は同じ中身の写しとみて進む。
    if (process.platform !== 'win32') await syncToDisk(folder, 'r');
  };
  try {
    const raw = await watch('readFile', file, () => readFile(file, 'utf8')).catch(error => { if (errorCode(error) === 'ENOENT') return null; throw error; });
    if (raw === null) return;
    const stored = JSON.parse(raw) as { document?: { schemaVersion?: unknown } };
    if (stored.document?.schemaVersion !== 2) return;
    temporaryLeft = true;
    await mutate('writeData', temporary, () => writeFile(temporary, raw, { flag: 'wx', mode: 0o600 }));
    await syncToDisk(temporary, 'r+');
    /**
     * 既にある写しを読む。無ければ null。読めない写し（権限など）は同じ中身かの確かめから外し（'unreadable'）、
     * どの写しを外したかを 1 つにつき 1 行記録する。応答しない時（UnresponsiveFileError）は外さず、保存を止める。
     */
    const skipped = new Set<string>();
    const readExisting = async (path: string): Promise<string | null | 'unreadable'> => {
      try { return await watch('readFile', path, () => readFile(path, 'utf8')); }
      catch (error) {
        if (errorCode(error) === 'ENOENT') return null;
        if (error instanceof UnresponsiveFileError) throw error;
        if (!skipped.has(path)) {
          skipped.add(path);
          console.warn(`[format3-copy] 写し「${basename(path)}」（${fileLocationLabel(path)}）を読めないため、同じ中身かの確かめから外しました`, errorCode(error) ?? '');
        }
        return 'unreadable';
      }
    };
    /**
     * 使い回す同じ中身の写しの変更日を今にする（中身は変えない）。確認の窓の戻し方は「変更日が一番新しい写し」を選ばせるので、
     * 古い変更日のままだと、後から置いた別の中身の写しを選ばせる（写し A → 写し B → A からやり直した時）。
     * 変えられない時（権限など）は false: 呼び手は使い回さず、新しい写しを別の名前に置く。応答しない時は保存を止める。
     */
    const touch = async (path: string): Promise<boolean> => {
      const time = new Date();
      try { await mutate('write', path, () => utimes(path, time, time)); return true; }
      catch (error) {
        if (error instanceof UnresponsiveFileError) throw error;
        console.warn(`[format3-copy] 写し「${basename(path)}」（${fileLocationLabel(path)}）の変更日を更新できないため、新しい写しを置きます`, errorCode(error) ?? '');
        return false;
      }
    };
    /**
     * target に写しを置く。名前が既にあれば（写しでも予約でも）中身を書き換えず、いまの版 2 と同じで変更日を今にできたら 'same'、
     * ほか（読めない物も）は 'different'（呼び手は日時つきの名前へ進む）。
     */
    const place = async (target: string): Promise<'placed' | 'same' | 'different'> => {
      const reserved = await mutate('write', target, () => writeFile(target, reservationText(), { flag: 'wx', mode: 0o600 }))
        .then(() => true, error => { if (errorCode(error) === 'EEXIST') return false; throw error; });
      if (!reserved) return await readExisting(target) === raw && await touch(target) ? 'same' : 'different';
      await replaceWithTemporary(target);
      return 'placed';
    };
    if (await place(copy) !== 'different') return;
    // 日時つきの写しに今の版 2 と同じ中身の物が既にあれば、新しい写しを作らない（決まった名前に中断跡の予約が残ると、
    // 保存を試すたびに同じ中身の写しが増える）。読み取りは締め切りつき。読めない写しは同じとみなさない（新しい写しを別の名前に置く）。
    for (const name of (await watch('readdir', folder, () => readdir(folder))).filter(item => DATED_COPY_NAME.test(item))) {
      if (await readExisting(join(folder, name)) === raw && await touch(join(folder, name))) return;
    }
    const time = options.now?.() ?? new Date();
    for (let attempt = 1; attempt <= DATED_NAME_ATTEMPTS; attempt++) {
      if (await place(join(folder, datedCopyName(time, attempt))) !== 'different') return;
    }
    throw new Error('日時つきの写しの名前が空いていません');
  } catch (error) {
    if (error instanceof UnresponsiveFileError) throw unresponsiveCopy(error);
    throw new HttpError(500, `${COPY_FAILED}（${fileLocationLabel(copy)}）`, { cause: error });
  } finally {
    if (temporaryLeft) await mutate('remove', temporary, () => rm(temporary, { force: true }), true).catch(() => undefined);
  }
}

/**
 * 保存の経路（/save）。版 2 から版 3 へ変わる保存の時だけ、保存の前に写しを残す。
 * 版はメモリの文書から読む。編集中が版 3 でない保存と、ディスクが既に版 3 の保存は、保存だけ（3d の前の /save）と同じファイル操作で済む。
 * ディスクの版は、save が確かめる内容ハッシュ（ディスクとメモリの保存版が同じこと）と同じ前提で、メモリの保存版から読む。
 */
export async function saveWithFormat3Copy(sessions: Pick<SequenceService, 'schemaVersions' | 'save'>, directory: string, request: Parameters<SequenceService['save']>[1]) {
  const versions = sessions.schemaVersions(directory, request.sessionId);
  if (versions?.editing === 3 && versions.saved !== 3) await keepCopyBeforeFormat3(directory, { schemaVersion: versions.editing });
  return sessions.save(directory, request);
}
