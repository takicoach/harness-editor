/**
 * 版の履歴（束 D2）の「別案として複製」。選んだ版の中身で新しい案件を作る。
 * 編集データ（シーケンス文書）は写すが、素材は複製しない:
 *   - 案件の中のファイル（取り込み済みの素材・部品・旧形式の public/）はハードリンク（ディスク上の同じ実体）。
 *     ハードリンクを作れない場所（別のドライブ・exFAT など）だけは複写する（APFS では複製の印を付けた写しで容量を使わない）。
 *   - 参照の素材（.harness/references のリンク）は同じ参照先へのリンクと同じ記録。
 * 取り込み済みの素材は中身を書き換えない決まり（音の補正は新しい素材を登録する）なので、実体を共有しても互いを壊さない。
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, readlink, realpath, symlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { SequenceDocument } from '../../core/sequence/model';
import { HttpError } from '../http';
import { precheckProjectName } from '../projectCreationChecks';
import { createInOwnedDirectory } from './create';
import { SequenceStore } from './store';
import { assertVersionAssetsPresent, assertVersionContentHash, assertVersionReferenceTargetsPresent, findVersion, observeAssetEntry, readVersionSnapshot, recordVersion } from './versions';

const NAME_SUFFIX = '-別案';

function insideProject(project: string, file: string): string {
  const target = join(project, file);
  const rel = relative(project, target);
  if (!file || isAbsolute(file) || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) throw new Error('案件の外の場所です');
  return target;
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
type Observed = 'present' | 'absent' | 'unknown';
/**
 * 元の案件の素材と、その台帳（`<素材>.json`）の有無を 1 回ずつ観測して表にする。present＝通常のファイルかリンク、
 * absent＝無い（ENOENT）、unknown＝案件の外の場所・フォルダ等の使えない物・読めない（欠けとして断る側。前から無いには入れない）。
 * 欠けの確かめと「前から無い（許す）」と、台帳が複製の時にもあるべきかを、この 1 つの表で決める（観測を分けると、間に無くなった物を前から無いとみなす）。
 * 観測は締め切りつきの非同期（応答しないドライブでサーバーを止めない）。応答しなければ 503 で、何も作らない。
 */
async function observeFiles(source: string, files: readonly string[]): Promise<Map<string, Observed>> {
  const observed = new Map<string, Observed>();
  for (const file of files.flatMap(item => [item, `${item}.json`])) {
    let path: string;
    try { path = insideProject(source, file); } catch { observed.set(file, 'unknown'); continue; }
    observed.set(file, await observeAssetEntry(path));
  }
  return observed;
}
/** 確かめの後に素材が無くなった（別案を作っている間にゴミ箱へ移された等）。 */
class VanishedDuringDuplicate extends Error {}

/**
 * absent: 確かめの時に既に無かった場所。それ以外が見つからなければ VanishedDuringDuplicate。
 * recordSeen: 観測の時に台帳があったか。あったのに複製の時に無ければ VanishedDuringDuplicate。
 */
async function shareFile(source: string, destination: string, file: string, absent: ReadonlySet<string>, recordSeen: boolean): Promise<void> {
  const from = insideProject(source, file), to = insideProject(destination, file);
  let info;
  try { info = await lstat(from); }
  catch (error) {
    if (!missing(error)) throw error;
    if (absent.has(file)) return; // 元でも前から見つからない素材は、複製でも同じく見つからないまま
    throw new VanishedDuringDuplicate();
  }
  await mkdir(dirname(to), { recursive: true });
  if (info.isSymbolicLink()) await symlink(await readlink(from), to);
  else if (info.isFile()) {
    try { await link(from, to); }
    catch { await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); }
  } else throw new Error('素材が通常のファイルではありません');
  // 素材の台帳の記録（取り込み済み・参照）。小さいので写す。リンクはたどらない（通常のファイルだけ）。
  const record = await lstat(`${from}.json`).catch(error => { if (missing(error)) return null; throw error; });
  if (!record && recordSeen) throw new VanishedDuringDuplicate();
  if (record?.isFile()) await copyFile(`${from}.json`, `${to}.json`, constants.COPYFILE_EXCL);
  else if (record) throw new Error('素材の記録が通常のファイルではありません');
}

async function availableName(root: string, base: string): Promise<string> {
  const parent = await realpath(root);
  const stem = `${base.slice(0, 80 - NAME_SUFFIX.length - 2)}${NAME_SUFFIX}`;
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? stem : `${stem}${n}`;
    try { precheckProjectName(parent, name); return name; } catch (error) { if (!(error instanceof HttpError) || error.status !== 409) throw error; }
  }
  throw new HttpError(409, '別案の名前が空いていません。古い別案を整理してください');
}

function readSavedForExemption(source: string): SequenceDocument | null {
  try { return new SequenceStore(source).load()?.document ?? null; }
  catch (error) {
    console.warn('[versions] 保存済みの編集データを読めないため、今の文書との見比べなしで複製の確かめを行います', error instanceof Error ? error.message : error);
    return null;
  }
}

/** editing: 元の案件の開いている編集セッションの文書（あれば）。素材の欠けの見逃しの基準にし、無ければ保存済みの文書を使う。 */
export async function duplicateVersionAsProject(root: string, source: string, versionId: string, signal: AbortSignal, expectedContentHash: string,
  editing?: SequenceDocument): Promise<{ id: string }> {
  const entry = findVersion(source, versionId);
  // 画面が見ている中身と違えば（手での自動保存が同じ版 ID の中身を更新した）、何も作らない。
  assertVersionContentHash(entry, expectedContentHash);
  // 確かめた中身ハッシュの控えを読む（版 ID で読み直すと、間に同じ版 ID の中身が替わった時に確かめていない中身で作る）。
  const document = readVersionSnapshot(source, entry);
  // 版の素材が元の案件に無ければ（ゴミ箱へ移した等）新しい案件を作らない。前から無い素材（編集中、無ければ保存済みの文書でも無い）は従来どおり見逃す。
  // 保存済みの文書が読めない（JSON が壊れている・読み取りの失敗）時は、今の文書なしで続ける: 「前から無い素材」の見逃しをせず、
  // 版の素材が全部そろっている時だけ作る（版からの複製は、壊れた保存ファイルからの復旧の手段。保存ファイルは書き換えない）。
  const current = editing ?? readSavedForExemption(source);
  const files = [...new Set([...document.assets.map(asset => asset.file), ...Object.values(document.rendering?.staticFiles ?? {})])];
  // 素材の有無は 1 回だけ観測し、欠けの確かめと、欠けていても許す素材（前から無い）を同じ表で決める
  // （参照先を待つ間・2 回目の観測までにゴミ箱へ移された素材を、前から無いとしない。後で無くなった素材は複製の途中で 409）。
  // 表ができてから後は同期で決める（表を作った後の確かめの間に await を挟まない）。
  const observed = await observeFiles(source, files);
  assertVersionAssetsPresent(source, document, current, file => observed.get(file) === 'present');
  const absent = new Set(files.filter(file => observed.get(file) === 'absent'));
  await assertVersionReferenceTargetsPresent(source, document, current);
  const sourceName = basename(source);
  const name = await availableName(root, sourceName);
  // 作れなかった時、作りかけの案件（この要求が作ったフォルダ。中は元の素材へのハードリンクと写しだけ）は createInOwnedDirectory が片付ける。
  const result = await createInOwnedDirectory(root, name, precheckProjectName, signal, async (directory, id) => {
    for (const file of files) {
      signal.throwIfAborted();
      try { await shareFile(source, directory, file, absent, observed.get(`${file}.json`) === 'present'); }
      catch (error) {
        if (signal.aborted) throw error;
        const asset = document.assets.find(item => item.file === file);
        if (error instanceof VanishedDuringDuplicate)
          throw new HttpError(409, `素材「${asset?.name ?? file}」が別案を作っている間に見つからなくなりました（ゴミ箱へ移した等）。素材を戻してから、もう一度複製してください。`);
        throw new HttpError(422, `素材「${asset?.name ?? file}」を別案へ複製できません。素材の接続と保存先を確認してください。`);
      }
    }
    // 文書の ID は案件名ではなく新しい識別子（案件名は日本語を含みうるが、文書の ID は英数字の決まり）。
    return { ...document, id: randomUUID(), name: id, revision: 0 };
  });
  const copy = join(await realpath(root), result.id);
  try {
    const loaded = new SequenceStore(copy).load();
    if (loaded) recordVersion(copy, { kind: 'start', label: `「${sourceName}」の${entry.label ? `「${entry.label}」` : '版'}から複製`, document: loaded.document, contentHash: loaded.contentHash });
  } catch (error) { console.warn('[versions] 別案の最初の版を記録できませんでした', error); }
  return result;
}
