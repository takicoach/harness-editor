// src/server/trashStore.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync,
  symlinkSync, lstatSync, readdirSync, utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { moveToTrash, listTrash, restoreFromTrash, emptyTrash, TRASH_DIR, moveAssetBundleToTrash, restoreAssetBundleFromTrash } from './trashStore';
import { HttpError } from './http';

/**
 * 記録（trash-manifest.json）の読み書きへの割り込み。afterManifestRead は次の 1 回の記録の読みの直後に走る（別のサーバーの書き手の再現）。
 * failManifestWrite は記録の一時ファイルの書き込みを失敗させる（記録の保存だけが失敗する場面の再現）。
 */
const fsHooks = vi.hoisted(() => ({ afterManifestRead: undefined as (() => void) | undefined, failManifestWrite: false, partialManifestWrite: false,
  duringTombstoneRemove: undefined as (() => void) | undefined,
  /** 真を返す場所の読み取り（readFileSync・statSync・lstatSync）を EIO で失敗させる。existsSync は本物と同じく false を返す。 */
  unreadable: undefined as ((path: string) => boolean) | undefined,
  /** 真の間、次の 1 回の記録の読み取りを途中までにする（一時的に途中までしか読めなかった場面）。 */
  truncateManifestOnce: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const eio = (path: unknown) => fsHooks.unreadable?.(String(path)) === true;
  const fail = (path: unknown) => { throw Object.assign(new Error(`EIO: i/o error, ${String(path)}`), { code: 'EIO' }); };
  const statSync = ((...args: Parameters<typeof actual.statSync>) => eio(args[0]) ? fail(args[0]) : actual.statSync(...args)) as typeof actual.statSync;
  const lstatSync = ((...args: Parameters<typeof actual.lstatSync>) => eio(args[0]) ? fail(args[0]) : actual.lstatSync(...args)) as typeof actual.lstatSync;
  const existsSync = ((path: Parameters<typeof actual.existsSync>[0]) => eio(path) ? false : actual.existsSync(path)) as typeof actual.existsSync;
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (eio(args[0])) fail(args[0]);
    if (fsHooks.truncateManifestOnce && String(args[0]).endsWith(`${sep}trash-manifest.json`)) {
      fsHooks.truncateManifestOnce = false;
      return String(actual.readFileSync(...args)).slice(0, 12);
    }
    const value = actual.readFileSync(...args);
    const run = fsHooks.afterManifestRead;
    if (run && String(args[0]).endsWith(`${sep}trash-manifest.json`)) { fsHooks.afterManifestRead = undefined; run(); }
    return value;
  }) as typeof actual.readFileSync;
  const writeFileSync = ((...args: Parameters<typeof actual.writeFileSync>) => {
    if (fsHooks.failManifestWrite && /trash-manifest\.json.*\.tmp$/.test(String(args[0]))) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    // 半端に書いてから投げる（空きが尽きた・ドライブが外れた時の、途中まで書けた一時ファイル）。
    if (fsHooks.partialManifestWrite && /trash-manifest\.json.*\.tmp$/.test(String(args[0]))) {
      actual.writeFileSync(args[0], String(args[1]).slice(0, 10));
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    }
    return actual.writeFileSync(...args);
  }) as typeof actual.writeFileSync;
  // duringTombstoneRemove は次の 1 回の tombstone（.trash/<uuid>）の削除の前に走る（実体の削除中の別の操作の再現）。
  const rmSync = ((...args: Parameters<typeof actual.rmSync>) => {
    const run = fsHooks.duringTombstoneRemove;
    if (run && /[\\/]\.trash[\\/][0-9a-f-]{36}$/i.test(String(args[0]))) { fsHooks.duringTombstoneRemove = undefined; run(); }
    return actual.rmSync(...args);
  }) as typeof actual.rmSync;
  const replaced = { readFileSync, writeFileSync, rmSync, statSync, lstatSync, existsSync };
  return { ...actual, ...replaced, default: { ...actual, ...replaced } };
});

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'sme-trash-'));
});
afterEach(() => {
  fsHooks.afterManifestRead = undefined;
  fsHooks.failManifestWrite = false;
  fsHooks.partialManifestWrite = false;
  fsHooks.duringTombstoneRemove = undefined;
  fsHooks.unreadable = undefined;
  fsHooks.truncateManifestOnce = false;
  rmSync(base, { recursive: true, force: true });
});

/** tombstone の更新時刻を 2 時間前にする（孤児として掃除してよい古さ）。 */
function ageTombstone(id: string): void {
  const past = new Date(Date.now() - 2 * 60 * 60_000);
  utimesSync(join(base, TRASH_DIR, id), past, past);
}

function writeMaterial(rel: string, content = 'data'): void {
  mkdirSync(join(base, rel, '..'), { recursive: true });
  writeFileSync(join(base, rel), content, 'utf8');
}

describe('moveToTrash / listTrash', () => {
  it('UUID tombstone へ移動し manifest に元パス・種別・削除日時を記録する', () => {
    writeMaterial('public/se/beep.mp3');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    expect(existsSync(join(base, 'public/se/beep.mp3'))).toBe(false);
    expect(existsSync(join(base, TRASH_DIR, entry.id, 'beep.mp3'))).toBe(true);
    expect(entry.kind).toBe('se');
    expect(entry.originalPath).toBe('public/se/beep.mp3');
    expect(Number.isNaN(Date.parse(entry.deletedAt))).toBe(false);
    expect(listTrash(base).map((e) => e.id)).toContain(entry.id);
  });

  it('symlink は拒否し、リンクも外部実体も unlink しない（必須ケース）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeFileSync(join(outside, 'real.mp4'), 'REAL', 'utf8');
      mkdirSync(join(base, 'public'), { recursive: true });
      symlinkSync(join(outside, 'real.mp4'), join(base, 'public', 'linked.mp4'));
      expect(() => moveToTrash(base, 'public/linked.mp4', 'video')).toThrowError(HttpError);
      // 外部実体もリンク自身も残っている
      expect(readFileSync(join(outside, 'real.mp4'), 'utf8')).toBe('REAL');
      expect(lstatSync(join(base, 'public', 'linked.mp4')).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('存在しない対象は 404', () => {
    expect(() => moveToTrash(base, 'public/se/nothing.mp3', 'se')).toThrowError(/見つかりません/);
  });

  it('rename が失敗しても作りかけの tombstone を残さない（baseDir 自身の削除）', () => {
    // '.' は baseDir 自身を指す。自分自身を自分の配下へ移動する rename は必ず失敗する。
    expect(() => moveToTrash(base, '.', 'project')).toThrowError(HttpError);
    const leftovers = existsSync(join(base, TRASH_DIR))
      ? readdirSync(join(base, TRASH_DIR)).filter((n) => n !== 'trash-manifest.json')
      : [];
    expect(leftovers).toEqual([]);
    expect(existsSync(base)).toBe(true);
  });

  it('manifest が壊れていたら、一覧は空で落ちず、削除の時に壊れた記録を退けて（消さず）空の記録から続ける', () => {
    mkdirSync(join(base, TRASH_DIR), { recursive: true });
    writeFileSync(join(base, TRASH_DIR, 'trash-manifest.json'), '{broken', 'utf8');
    writeMaterial('public/se/beep.mp3');
    expect(listTrash(base)).toEqual([]);
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
    const aside = readdirSync(join(base, TRASH_DIR)).filter((n) => /^manifest\.broken-.+\.json$/.test(n));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(base, TRASH_DIR, aside[0]!), 'utf8')).toBe('{broken');
  });
});

describe('moveToTrash の .trash 封じ込め', () => {
  /**
   * P1: `.trash` 自体が外部フォルダへの symlink だと、tombstone の作成
   * （mkdirSync）と renameSync が**プロジェクト外へデータを持ち出す**。
   * 削除・掃除と同じ入口ガードを移動経路にも通す（ガードの 3 経路目）。
   */
  it('.trash が外部への symlink なら移動を拒否し、実体はプロジェクト内に残る', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-move-'));
    try {
      writeMaterial('public/se/beep.mp3', 'SOUND');
      symlinkSync(outside, join(base, TRASH_DIR));

      expect(() => moveToTrash(base, 'public/se/beep.mp3', 'se')).toThrow(
        /ゴミ箱がプロジェクトの外を指している/,
      );
      // 実体はプロジェクト内に残る（外へ運ばれていない）。
      expect(readFileSync(join(base, 'public/se/beep.mp3'), 'utf8')).toBe('SOUND');
      // 外部側には tombstone も実体も生えていない。
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('restoreFromTrash', () => {
  it('元パスへ復元し、tombstone と manifest から消える（必須ケース）', () => {
    writeMaterial('public/se/beep.mp3', 'SOUND');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    const r = restoreFromTrash(base, entry.id);
    expect(r.restoredPath).toBe(join('public/se', 'beep.mp3'));
    expect(readFileSync(join(base, 'public/se/beep.mp3'), 'utf8')).toBe('SOUND');
    expect(listTrash(base)).toEqual([]);
    expect(readdirSync(join(base, TRASH_DIR)).filter((n) => n !== 'trash-manifest.json')).toEqual([]);
  });

  it('同名衝突は -2 連番（uploadMaterial と同じ規則）で回避する', () => {
    writeMaterial('public/se/beep.mp3', 'OLD');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    writeMaterial('public/se/beep.mp3', 'NEW'); // 削除後に同名を再アップロードした状況
    const r = restoreFromTrash(base, entry.id);
    expect(r.restoredPath).toBe(join('public/se', 'beep-2.mp3'));
    expect(readFileSync(join(base, 'public/se/beep-2.mp3'), 'utf8')).toBe('OLD');
    expect(readFileSync(join(base, 'public/se/beep.mp3'), 'utf8')).toBe('NEW');
  });

  it('復元先ディレクトリが消えていても再作成して復元する', () => {
    writeMaterial('public/images/sub/logo.png');
    const entry = moveToTrash(base, 'public/images/sub/logo.png', 'image');
    rmSync(join(base, 'public/images'), { recursive: true, force: true });
    const r = restoreFromTrash(base, entry.id);
    expect(r.restoredPath).toBe(join('public/images/sub', 'logo.png'));
    expect(existsSync(join(base, 'public/images/sub/logo.png'))).toBe(true);
  });

  it('未知の entryId は 404', () => {
    expect(() => restoreFromTrash(base, 'no-such-id')).toThrowError(/見つかりません/);
  });

  /**
   * リンク化のあと外付けを外したまま「ゴミ箱から動画を復元」した場合（I-2）。
   * 復元先には symlink が居座っている。連番回避で main-2.mp4 を作ると videoConfig.ts と
   * 食い違い、**リンク切れのまま画面も書き出しも直らない**。symlink を外して元の名前で
   * 戻し、リンク記録も消して「コピー実体のプロジェクト」へ整合させる。
   */
  it('動画の復元先が symlink なら置き換えて videoLink.json も消す', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeMaterial('public/main.mp4', 'REAL-COPY');
      const entry = moveToTrash(base, 'public/main.mp4', 'video');
      // リンク化後の状態を作る（切れたリンク＋記録）。
      writeFileSync(join(outside, 'take1.mp4'), 'REAL-COPY', 'utf8');
      symlinkSync(join(outside, 'take1.mp4'), join(base, 'public', 'main.mp4'));
      mkdirSync(join(base, '.sme'), { recursive: true });
      writeFileSync(join(base, '.sme', 'videoLink.json'), JSON.stringify({ target: join(outside, 'take1.mp4') }), 'utf8');

      const r = restoreFromTrash(base, entry.id);
      expect(r.restoredPath).toBe(join('public', 'main.mp4'));
      expect(lstatSync(join(base, 'public', 'main.mp4')).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(base, 'public', 'main.mp4'), 'utf8')).toBe('REAL-COPY');
      expect(existsSync(join(base, '.sme', 'videoLink.json'))).toBe(false);
      // 外部の実体は消さない（symlink を外しただけ）。
      expect(readFileSync(join(outside, 'take1.mp4'), 'utf8')).toBe('REAL-COPY');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('動画以外の復元は symlink を置き換えない（従来どおり連番で逃げる）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeMaterial('public/BGM/bgm.mp3', 'OLD');
      const entry = moveToTrash(base, 'public/BGM/bgm.mp3', 'bgm');
      writeFileSync(join(outside, 'x.mp3'), 'EXTERNAL', 'utf8');
      symlinkSync(join(outside, 'x.mp3'), join(base, 'public', 'BGM', 'bgm.mp3'));
      const r = restoreFromTrash(base, entry.id);
      expect(r.restoredPath).toBe(join('public/BGM', 'bgm-2.mp3'));
      expect(lstatSync(join(base, 'public', 'BGM', 'bgm.mp3')).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('emptyTrash', () => {
  it('entryId 指定でその1件だけ完全削除する', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    const b = moveToTrash(base, 'public/se/b.mp3', 'se');
    expect(emptyTrash(base, a.id)).toEqual({ removed: 1 });
    expect(listTrash(base).map((e) => e.id)).toEqual([b.id]);
    expect(existsSync(join(base, TRASH_DIR, a.id))).toBe(false);
  });

  it('entryId なしで全件空にする', () => {
    writeMaterial('public/se/a.mp3');
    moveToTrash(base, 'public/se/a.mp3', 'se');
    expect(emptyTrash(base)).toEqual({ removed: 1 });
    expect(listTrash(base)).toEqual([]);
  });

  it('全件空にすると manifest 未参照の孤児 tombstone も回収する（再レビュー M-3）', () => {
    // 孤児＝記録だけ失われた実体（manifest 保存失敗・手動編集・検証落ち entry の除外）。
    // 一覧に出ないので利用者はどう操作しても消せず、ディスクを食い続ける。
    const orphan = randomUUID();
    mkdirSync(join(base, TRASH_DIR, orphan), { recursive: true });
    writeFileSync(join(base, TRASH_DIR, orphan, 'lost.mp3'), 'LOST', 'utf8');
    ageTombstone(orphan);
    // UUID 形式でないディレクトリは掃除対象外（第三者が置いたものを消さない）。
    mkdirSync(join(base, TRASH_DIR, 'notes'), { recursive: true });
    writeMaterial('public/se/a.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');

    // removed は「一覧に出ていた件数」のまま（利用者に見えていた数と食い違わせない）。
    expect(emptyTrash(base)).toEqual({ removed: 1 });
    expect(existsSync(join(base, TRASH_DIR, a.id))).toBe(false);
    expect(existsSync(join(base, TRASH_DIR, orphan))).toBe(false);
    expect(existsSync(join(base, TRASH_DIR, 'notes'))).toBe(true);
    expect(existsSync(join(base, TRASH_DIR, 'trash-manifest.json'))).toBe(true);
  });

  /**
   * `.trash` ごと外部へ向けられていると、UUID 名が一致するだけで外部ディレクトリを
   * recursive 削除してしまう。**全件・単件のどちらの経路でも**入口で弾く
   * （単件でも削除は `.trash/<uuid>` の recursive rm なので被害は同じ）。
   */
  it('.trash 自体が外部への symlink なら全件削除を拒否する（外部を消さない）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      const orphan = randomUUID();
      mkdirSync(join(outside, orphan), { recursive: true });
      writeFileSync(join(outside, orphan, 'keep.mp3'), 'KEEP', 'utf8');
      symlinkSync(outside, join(base, TRASH_DIR));

      expect(() => emptyTrash(base)).toThrow(HttpError);
      expect(readFileSync(join(outside, orphan, 'keep.mp3'), 'utf8')).toBe('KEEP');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('.trash 自体が外部への symlink なら単件削除も拒否する（経路の非対称を作らない）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-single-'));
    try {
      // manifest から参照される「検証を通る」entry を外部側に用意する。単件経路は
      // manifest を引いてから消しにいくため、ガードが無いと外部の実体が消える。
      // isValidTrashEntry の必須キー（id / kind / name / originalPath / deletedAt）を
      // 満たさないと一覧から落ちて 404 になり、**ガードの有無に関わらず throw する**
      // ＝検査にならない。実際に一覧へ載ることを先に確かめてから消しにいく。
      const id = randomUUID();
      mkdirSync(join(outside, id), { recursive: true });
      writeFileSync(join(outside, id, 'keep.mp3'), 'KEEP', 'utf8');
      writeFileSync(
        join(outside, 'trash-manifest.json'),
        JSON.stringify({
          version: 1,
          entries: [
            {
              id,
              kind: 'se',
              name: 'keep.mp3',
              originalPath: 'public/se/keep.mp3',
              deletedAt: new Date().toISOString(),
              sizeBytes: 4,
            },
          ],
        }),
        'utf8',
      );
      symlinkSync(outside, join(base, TRASH_DIR));
      expect(listTrash(base).map((e) => e.id)).toEqual([id]); // 前提: 404 経路ではない

      // 文言まで固定する。「見つかりません」(404) では素通りと区別できない。
      expect(() => emptyTrash(base, id)).toThrow(/ゴミ箱がプロジェクトの外を指している/);
      // アブレーション: ガードが無ければこの実体は消える。存在検査まで見る。
      expect(existsSync(join(outside, id, 'keep.mp3'))).toBe(true);
      expect(readFileSync(join(outside, id, 'keep.mp3'), 'utf8')).toBe('KEEP');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  /**
   * 「空にする」も復元と同じ規約にする。tombstone を先に消してから manifest を書くと、
   * writeManifest が失敗したときに **実体は消えたのに記録だけ残る「ゴースト entry」**
   * ができる。一覧には出るが復元は「ゴミ箱の実体が見つかりません」で必ず失敗し、
   * 利用者はその行をどうやっても消せない。
   */
  it('空にする途中で manifest 保存が失敗しても、記録と実体が食い違わない', () => {
    writeMaterial('public/se/beep.mp3', 'SOUND');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    const stored = join(base, TRASH_DIR, entry.id, 'beep.mp3');
    // 記録の一時ファイルの書き込みだけを失敗させる。manifest 本体は普通のファイルの
    // ままなので **読みは通り、書き込みだけが失敗する**（tombstone の削除は
    // できる状態＝「先に消してから記録を書く」順序の穴をそのまま突ける）。
    fsHooks.failManifestWrite = true;

    expect(() => emptyTrash(base)).toThrow();

    // 実体も記録も残っている（ゴーストを作らない）。
    expect(existsSync(stored)).toBe(true);
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);

    // 原因が解消すれば正常に空にできる（恒久破損になっていない）。
    fsHooks.failManifestWrite = false;
    expect(emptyTrash(base)).toEqual({ removed: 1 });
    expect(existsSync(stored)).toBe(false);
    expect(listTrash(base)).toEqual([]);
  });

  // 別のサーバーが .trash/<id> へ移した直後、manifest に書く前の実体は一覧に無いが孤児ではない。新しいものは掃除しない。
  it.each([
    ['only つき', (confirmed: string) => ({ only: new Set([confirmed]) })],
    ['keep つき', () => ({ keep: () => false })],
    ['制限なし', () => ({})],
  ] as const)('全件の完全削除（%s）は、一覧に無い移動直後の新しい tombstone を残し、古い孤児だけを消す', (_label, options) => {
    writeMaterial('public/se/a.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    const moving = randomUUID();
    mkdirSync(join(base, TRASH_DIR, moving), { recursive: true });
    writeFileSync(join(base, TRASH_DIR, moving, 'b.mp3'), 'MOVING', 'utf8');
    const stale = randomUUID();
    mkdirSync(join(base, TRASH_DIR, stale), { recursive: true });
    writeFileSync(join(base, TRASH_DIR, stale, 'lost.mp3'), 'LOST', 'utf8');
    ageTombstone(stale);
    expect(emptyTrash(base, undefined, options(a.id)).removed).toBe(1);
    expect(existsSync(join(base, TRASH_DIR, a.id))).toBe(false);
    expect(readFileSync(join(base, TRASH_DIR, moving, 'b.mp3'), 'utf8')).toBe('MOVING');
    expect(existsSync(join(base, TRASH_DIR, stale))).toBe(false);
  });

  it('entryId 指定のときは孤児を掃除しない（1件だけ消す操作の意味を変えない）', () => {
    const orphan = randomUUID();
    mkdirSync(join(base, TRASH_DIR, orphan), { recursive: true });
    writeMaterial('public/se/a.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    expect(emptyTrash(base, a.id)).toEqual({ removed: 1 });
    expect(existsSync(join(base, TRASH_DIR, orphan))).toBe(true);
  });
});

describe('manifest の検証（細工された trash-manifest.json）', () => {
  function writeManifestRaw(json: unknown): void {
    mkdirSync(join(base, TRASH_DIR), { recursive: true });
    writeFileSync(join(base, TRASH_DIR, 'trash-manifest.json'), JSON.stringify(json), 'utf8');
  }

  it('id が UUID でない細工 entry は emptyTrash で baseDir 外を消さない', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeFileSync(join(outside, 'keep.txt'), 'KEEP', 'utf8');
      // id を '../../..' 相当にして .trash/<id> の rmSync を外へ逃がそうとする細工。
      writeManifestRaw({
        version: 1,
        entries: [
          {
            id: `../../..${outside}`,
            kind: 'project',
            name: 'keep.txt',
            originalPath: 'keep.txt',
            deletedAt: new Date().toISOString(),
          },
        ],
      });
      expect(listTrash(base)).toEqual([]);
      expect(emptyTrash(base)).toEqual({ removed: 0 });
      expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('KEEP');
      expect(existsSync(outside)).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('検証で落とした件数を console.warn に出す（黙って消えない・再レビュー M-2）', () => {
    const iso = new Date().toISOString();
    writeManifestRaw({
      version: 1,
      entries: [
        { id: randomUUID(), kind: 'se', name: 'a.mp3', originalPath: '/etc/a.mp3', deletedAt: iso },
        { id: 'not-a-uuid', kind: 'se', name: 'b.mp3', originalPath: 'public/se/b.mp3', deletedAt: iso },
        { id: randomUUID(), kind: 'se', name: 'ok.mp3', originalPath: 'public/se/ok.mp3', deletedAt: iso },
      ],
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(listTrash(base)).toHaveLength(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('2');
    } finally {
      warn.mockRestore();
    }
  });

  it('全 entry が正しければ warn は出ない（正常時に鳴る警告にしない）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      writeMaterial('public/se/a.mp3');
      moveToTrash(base, 'public/se/a.mp3', 'se');
      listTrash(base);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('{"entries":[{}]} でも listTrash は落ちず空一覧を返す', () => {
    writeManifestRaw({ entries: [{}] });
    expect(listTrash(base)).toEqual([]);
  });

  it('originalPath が絶対パス・.. を含む entry は一覧から除外する', () => {
    const iso = new Date().toISOString();
    writeManifestRaw({
      version: 1,
      entries: [
        { id: randomUUID(), kind: 'se', name: 'a.mp3', originalPath: '/etc/a.mp3', deletedAt: iso },
        { id: randomUUID(), kind: 'se', name: 'b.mp3', originalPath: '../b.mp3', deletedAt: iso },
        { id: randomUUID(), kind: 'se', name: 'c/d.mp3', originalPath: 'public/se/d.mp3', deletedAt: iso },
        { id: randomUUID(), kind: 'se', name: 'e.mp3', originalPath: 'public/se/e.mp3', deletedAt: 'not-a-date' },
      ],
    });
    expect(listTrash(base)).toEqual([]);
  });

  it('細工 entry を復元しようとしても 404（baseDir 外へ書かない）', () => {
    writeManifestRaw({
      version: 1,
      entries: [
        {
          id: randomUUID(),
          kind: 'se',
          name: 'a.mp3',
          originalPath: '../escape.mp3',
          deletedAt: new Date().toISOString(),
        },
      ],
    });
    const entries = JSON.parse(
      readFileSync(join(base, TRASH_DIR, 'trash-manifest.json'), 'utf8'),
    ) as { entries: Array<{ id: string }> };
    expect(() => restoreFromTrash(base, entries.entries[0]!.id)).toThrowError(HttpError);
    expect(existsSync(join(base, '..', 'escape.mp3'))).toBe(false);
  });
});

describe('復元先の realpath 封じ込め（再レビュー M-1）', () => {
  it('復元先ディレクトリが外部への symlink なら復元せず、外部へ書かない', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      // 正規の手順でゴミ箱へ入れてから、元の場所（親ディレクトリ）を外部への symlink へ
      // すり替える。originalPath は 'public/se/beep.mp3' のままなので字面の包含検査
      // （resolve ベース）は通ってしまい、rename が外部フォルダへ着地する。
      writeMaterial('public/se/beep.mp3', 'INSIDE');
      const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
      rmSync(join(base, 'public', 'se'), { recursive: true, force: true });
      symlinkSync(outside, join(base, 'public', 'se'));

      expect(() => restoreFromTrash(base, entry.id)).toThrowError(HttpError);
      // 文言は経路ごとに分ける（復元で「削除できません」と出さない・再レビュー M-1）。
      expect(() => restoreFromTrash(base, entry.id)).toThrowError(/復元できません/);
      expect(readdirSync(outside)).toEqual([]);
      // 実体はゴミ箱に残したまま（片道で消さない）。
      expect(existsSync(join(base, TRASH_DIR, entry.id, 'beep.mp3'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  /**
   * 再レビュー M-2: 封じ込め検査が mkdirSync より後ろにあると、検査で弾く前に
   * 外部 symlink の先へ空ディレクトリが生えてしまう（弾いたのに副作用が残る）。
   * 復元先の「実在する最上位の祖先」を mkdir の前に realpath 検査する。
   */
  it('復元先の親が外部 symlink なら、外部側に空ディレクトリを作らずに弾く', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeMaterial('public/se/beep.mp3', 'INSIDE');
      const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
      // public ごと外部 symlink へすり替える（外部側に se/ は無い＝復元は mkdir から始まる）。
      rmSync(join(base, 'public'), { recursive: true, force: true });
      symlinkSync(outside, join(base, 'public'));

      expect(() => restoreFromTrash(base, entry.id)).toThrowError(HttpError);
      expect(readdirSync(outside)).toEqual([]); // se/ が作られていない
      expect(existsSync(join(base, TRASH_DIR, entry.id, 'beep.mp3'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('通常の（symlink でない）復元先はこれまで通り復元できる', () => {
    writeMaterial('public/se/beep.mp3', 'INSIDE');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    expect(restoreFromTrash(base, entry.id).restoredPath).toBe(join('public/se', 'beep.mp3'));
    expect(readFileSync(join(base, 'public/se/beep.mp3'), 'utf8')).toBe('INSIDE');
  });
});

describe('親ディレクトリ symlink の封じ込め（二重防御）', () => {
  it('親ディレクトリが symlink で外を指す素材は移動できない（外部実体が残る）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-outside-'));
    try {
      writeFileSync(join(outside, 'real.mp3'), 'REAL', 'utf8');
      mkdirSync(join(base, 'public'), { recursive: true });
      // 末端ではなく親ディレクトリが symlink（末端 symlink 検査では検出できないケース）。
      symlinkSync(outside, join(base, 'public', 'BGM'));
      expect(() => moveToTrash(base, 'public/BGM/real.mp3', 'bgm')).toThrowError(HttpError);
      expect(readFileSync(join(outside, 'real.mp3'), 'utf8')).toBe('REAL');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('manifest 書き込み失敗時の巻き戻し', () => {
  it('rename 後に manifest 保存が失敗したら元パスへ戻して 500', () => {
    writeMaterial('public/se/beep.mp3', 'SOUND');
    // 記録の書き込みを失敗させる（記録が壊れた時は退けて続けるので、記録をディレクトリにする方法では失敗を作れない）。
    fsHooks.failManifestWrite = true;
    expect(() => moveToTrash(base, 'public/se/beep.mp3', 'se')).toThrowError(HttpError);
    fsHooks.failManifestWrite = false;
    // 素材は元の場所に戻っている（消失させない）
    expect(readFileSync(join(base, 'public/se/beep.mp3'), 'utf8')).toBe('SOUND');
    const leftovers = readdirSync(join(base, TRASH_DIR)).filter(
      (n) => n !== 'trash-manifest.json',
    );
    expect(leftovers).toEqual([]);
  });
});

describe('復元中の manifest 保存失敗', () => {
  /**
   * P2: 復元は「rename（実体を戻す）→ manifest 更新」の 2 段。manifest 更新が最後だと、
   * そこで失敗したときに **実体は復元済みなのに manifest には古い entry が残る**。
   * 以後の復元試行は `stored` を見に行って「ゴミ箱の実体が見つかりません」で
   * **恒久に失敗**し、一覧からも消せない entry が残る。
   *
   * manifest を先にコミットし、失敗したら rename を巻き戻すことで、
   * 「実体と記録が食い違ったまま固定される」状態を作らない。
   */
  it('復元中に manifest 保存が失敗したら巻き戻し、記録と実体が整合したまま残る', () => {
    writeMaterial('public/se/beep.mp3', 'SOUND');
    const entry = moveToTrash(base, 'public/se/beep.mp3', 'se');
    const stored = join(base, TRASH_DIR, entry.id, 'beep.mp3');
    const dest = join(base, 'public/se/beep.mp3');
    expect(existsSync(stored)).toBe(true);
    expect(existsSync(dest)).toBe(false);

    // 記録の一時ファイルの書き込みだけを失敗させる。readManifest（既存ファイルの読み）と
    // ゴミ箱の鍵は通り、tombstone 配下も書けるままなので rename とその巻き戻しは動く
    // ＝「manifest 保存だけが失敗」を正確に再現できる（.trash を読み取り専用にすると、先に鍵が作れず落ちる）。
    fsHooks.failManifestWrite = true;
    expect(() => restoreFromTrash(base, entry.id)).toThrow(HttpError);
    fsHooks.failManifestWrite = false;

    // 巻き戻し済み: 実体は tombstone に戻り、復元先には出ていない。
    expect(existsSync(stored)).toBe(true);
    expect(existsSync(dest)).toBe(false);
    // 記録も残っている（実体と食い違わない）。
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
    // 恒久不整合になっていないこと＝原因が解消すれば復元できる。
    expect(restoreFromTrash(base, entry.id).restoredPath).toBe(join('public', 'se', 'beep.mp3'));
    expect(readFileSync(dest, 'utf8')).toBe('SOUND');
    expect(listTrash(base)).toEqual([]);
  });
});

describe('プロジェクト（ディレクトリ）の tombstone', () => {
  it('ディレクトリごと移動・復元できる（拡張子なし名の -2 連番含む）', () => {
    mkdirSync(join(base, 'proj', 'src'), { recursive: true });
    writeFileSync(join(base, 'proj', 'src', 'a.ts'), 'A', 'utf8');
    const entry = moveToTrash(base, 'proj', 'project');
    expect(existsSync(join(base, 'proj'))).toBe(false);
    mkdirSync(join(base, 'proj')); // 復元前に同名ディレクトリができた状況
    const r = restoreFromTrash(base, entry.id);
    expect(r.restoredPath).toBe('proj-2');
    expect(readFileSync(join(base, 'proj-2', 'src', 'a.ts'), 'utf8')).toBe('A');
  });
});

/**
 * 新しい編集画面の素材のゴミ箱（2026-10-15）。管理素材は本体 `.harness/assets/<指紋>.<拡張子>` と台帳 `…json`、
 * リンク素材は本体のリンク `.harness/references/<指紋>.<拡張子>` と台帳 `…json` を **1 つの tombstone** へ一緒に入れる。
 * 本体だけを動かすと台帳が残って一覧が壊れ、本体だけを戻すと台帳を失うため、組で動かし組で戻す。
 */
describe('素材の組（本体＋台帳）のゴミ箱', () => {
  const MAIN = '.harness/assets/' + 'a'.repeat(64) + '.wav';
  const fields = { companions: ['a'.repeat(64) + '.wav.json'], assetId: 'media-' + 'a'.repeat(24), displayName: '効果音.wav', mediaType: 'effect' };
  function writeManaged(): void {
    writeMaterial(MAIN, 'SOUND');
    writeMaterial(MAIN + '.json', 'LEDGER');
  }

  it('本体と台帳を 1 つの tombstone へ移し、組の記録（台帳の名前・素材 ID・表示名）を残す', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    expect(existsSync(join(base, MAIN))).toBe(false);
    expect(existsSync(join(base, MAIN + '.json'))).toBe(false);
    expect(readFileSync(join(base, TRASH_DIR, entry.id, 'a'.repeat(64) + '.wav'), 'utf8')).toBe('SOUND');
    expect(readFileSync(join(base, TRASH_DIR, entry.id, 'a'.repeat(64) + '.wav.json'), 'utf8')).toBe('LEDGER');
    const [listed] = listTrash(base);
    expect(listed).toMatchObject({ id: entry.id, kind: 'asset', originalPath: MAIN, ...fields, link: false });
  });

  it('往復すると本体も台帳も元の場所へ戻り、記録と tombstone が消える', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    expect(restoreAssetBundleFromTrash(base, entry.id)).toEqual({ restoredPath: MAIN, reused: false });
    expect(readFileSync(join(base, MAIN), 'utf8')).toBe('SOUND');
    expect(readFileSync(join(base, MAIN + '.json'), 'utf8')).toBe('LEDGER');
    expect(listTrash(base)).toEqual([]);
    expect(readdirSync(join(base, TRASH_DIR)).filter((n) => n !== 'trash-manifest.json')).toEqual([]);
  });

  it('リンク素材はリンクそのものを移し、リンク先の元ファイルは中身もパスも変わらない（往復・完全削除とも）', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-linked-original-'));
    try {
      const original = join(outside, '元の効果音.wav');
      writeFileSync(original, 'ORIGINAL', 'utf8');
      const leaf = '.harness/references/' + 'b'.repeat(64) + '.wav';
      mkdirSync(join(base, '.harness/references'), { recursive: true });
      symlinkSync(original, join(base, leaf));
      writeMaterial(leaf + '.json', 'REFERENCE-LEDGER');
      const linkFields = { ...fields, companions: ['b'.repeat(64) + '.wav.json'] };

      const entry = moveAssetBundleToTrash(base, leaf, linkFields, { link: true });
      expect(lstatSync(join(base, TRASH_DIR, entry.id, 'b'.repeat(64) + '.wav')).isSymbolicLink()).toBe(true);
      expect(existsSync(join(base, leaf))).toBe(false);
      expect(readFileSync(original, 'utf8')).toBe('ORIGINAL');
      expect(listTrash(base)[0]).toMatchObject({ link: true });

      restoreAssetBundleFromTrash(base, entry.id);
      expect(lstatSync(join(base, leaf)).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(base, leaf), 'utf8')).toBe('ORIGINAL');

      const again = moveAssetBundleToTrash(base, leaf, linkFields, { link: true });
      expect(emptyTrash(base, again.id)).toEqual({ removed: 1 });
      expect(existsSync(join(base, TRASH_DIR, again.id))).toBe(false);
      // 完全削除してもリンク先は消えない（消すのはリンクだけ）。
      expect(readFileSync(original, 'utf8')).toBe('ORIGINAL');
      expect(readdirSync(outside)).toEqual(['元の効果音.wav']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('管理素材として渡した本体がリンクなら断り、何も動かさない', () => {
    const outside = mkdtempSync(join(tmpdir(), 'sme-linked-managed-'));
    try {
      writeFileSync(join(outside, 'real.wav'), 'REAL', 'utf8');
      mkdirSync(join(base, '.harness/assets'), { recursive: true });
      symlinkSync(join(outside, 'real.wav'), join(base, MAIN));
      writeMaterial(MAIN + '.json', 'LEDGER');
      expect(() => moveAssetBundleToTrash(base, MAIN, fields, { link: false })).toThrowError(HttpError);
      expect(lstatSync(join(base, MAIN)).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(base, MAIN + '.json'), 'utf8')).toBe('LEDGER');
      expect(listTrash(base)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('台帳が無ければ断り、本体も動かさない', () => {
    writeMaterial(MAIN, 'SOUND');
    expect(() => moveAssetBundleToTrash(base, MAIN, fields, { link: false })).toThrowError(/見つかりません/);
    expect(readFileSync(join(base, MAIN), 'utf8')).toBe('SOUND');
    expect(listTrash(base)).toEqual([]);
  });

  it('移した後に記録の保存が失敗したら、本体も台帳も元の場所へ戻す', () => {
    writeManaged();
    fsHooks.failManifestWrite = true;
    expect(() => moveAssetBundleToTrash(base, MAIN, fields, { link: false })).toThrowError(HttpError);
    fsHooks.failManifestWrite = false;
    expect(readFileSync(join(base, MAIN), 'utf8')).toBe('SOUND');
    expect(readFileSync(join(base, MAIN + '.json'), 'utf8')).toBe('LEDGER');
    expect(readdirSync(join(base, TRASH_DIR)).filter((n) => n !== 'trash-manifest.json')).toEqual([]);
  });

  it('戻す時に記録の保存が失敗したら、本体も台帳もゴミ箱へ戻し、記録も残る', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    fsHooks.failManifestWrite = true;
    expect(() => restoreAssetBundleFromTrash(base, entry.id)).toThrow(HttpError);
    fsHooks.failManifestWrite = false;
    expect(existsSync(join(base, MAIN))).toBe(false);
    expect(existsSync(join(base, MAIN + '.json'))).toBe(false);
    expect(readFileSync(join(base, TRASH_DIR, entry.id, 'a'.repeat(64) + '.wav.json'), 'utf8')).toBe('LEDGER');
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
  });

  it('戻し先に同じ名前（同じ中身）が全部あれば何も動かさず、使い回せることを返す（連番で逃げない）', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    writeManaged(); // 捨てた後に同じ素材をもう一度取り込んだ
    expect(restoreAssetBundleFromTrash(base, entry.id)).toEqual({ restoredPath: MAIN, reused: true });
    expect(readdirSync(join(base, '.harness/assets')).sort()).toEqual(['a'.repeat(64) + '.wav', 'a'.repeat(64) + '.wav.json']);
    // 片付けは呼び手が確かめてから行う（ここではゴミ箱の分は残る）。
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
  });

  it('戻し先に組の一部だけがあれば 409 で断り、何も動かさない', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    writeMaterial(MAIN, 'OTHER');
    expect(() => restoreAssetBundleFromTrash(base, entry.id)).toThrow(/一部/);
    expect(readFileSync(join(base, MAIN), 'utf8')).toBe('OTHER');
    expect(existsSync(join(base, MAIN + '.json'))).toBe(false);
    expect(existsSync(join(base, TRASH_DIR, entry.id, 'a'.repeat(64) + '.wav'))).toBe(true);
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
  });

  it('従来の復元（/api/trash/restore の restoreFromTrash）は素材の組を断る（本体だけ戻して台帳を失わない）', () => {
    writeManaged();
    const entry = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    expect(() => restoreFromTrash(base, entry.id)).toThrow(HttpError);
    expect(existsSync(join(base, MAIN))).toBe(false);
    expect(existsSync(join(base, TRASH_DIR, entry.id, 'a'.repeat(64) + '.wav.json'))).toBe(true);
    expect(listTrash(base).map((e) => e.id)).toEqual([entry.id]);
  });

  it('台帳の名前にパス区切りを含む細工された記録は一覧から落とす', () => {
    mkdirSync(join(base, TRASH_DIR), { recursive: true });
    const crafted = { id: randomUUID(), kind: 'asset', name: 'x.wav', originalPath: '.harness/assets/x.wav', deletedAt: new Date().toISOString(),
      companions: ['../../outside.json'], assetId: 'media-x', displayName: 'x', mediaType: 'audio', link: false };
    writeFileSync(join(base, TRASH_DIR, 'trash-manifest.json'), JSON.stringify({ version: 1, entries: [crafted] }), 'utf8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(listTrash(base)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});

// 記録の読み → 変更 → 書きは、プロセスをまたぐ鍵（.trash の SaveLock）の中で行う。同期の処理で割り込まれないことだけに
// 頼ると、別のサーバー（別のプロセス）が間に書いた項目を、古い読みからの書きが消す（消えた項目は 1 時間後に孤児として消える）。
// 別のサーバーの書き手は、記録の読みの直後に同じ関数をもう一度呼んで再現する（鍵の持ち主の pid は生きているので、別のプロセスと同じに見える）。
describe('ゴミ箱の記録の鍵（別のサーバーとの書き合い）', () => {
  /** 別のサーバーが b.mp3 をゴミ箱へ移す（断られたらその失敗を返す）。 */
  const otherServerMovesB = () => {
    const outcome: { error?: unknown } = {};
    fsHooks.afterManifestRead = () => {
      try { moveToTrash(base, 'public/se/b.mp3', 'se'); } catch (error) { outcome.error = error; }
    };
    return outcome;
  };
  /** b.mp3 は、元の場所にあるか、ゴミ箱の一覧にあるかのどちらか（どこからも消えていない）。 */
  const expectBNotLost = (outcome: { error?: unknown }) => {
    const listed = listTrash(base).some((entry) => entry.name === 'b.mp3');
    const atOriginal = existsSync(join(base, 'public/se/b.mp3'));
    expect({ listed, atOriginal }).not.toEqual({ listed: false, atOriginal: false });
    if (outcome.error !== undefined) expect(outcome.error).toMatchObject({ status: 409 });
  };
  it.each([
    ['全件の完全削除', () => emptyTrash(base)],
    ['確かめた項目だけの全件の完全削除', (a: string) => emptyTrash(base, undefined, { only: new Set([a]) })],
    ['ほかの項目の移動', () => moveToTrash(base, 'public/se/c.mp3', 'se')],
    ['ほかの項目の復元', (a: string) => restoreFromTrash(base, a)],
  ] as const)('%sが記録を読んだ後に別のサーバーが移した項目を、記録から消さない', (_label, act) => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    writeMaterial('public/se/c.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    const outcome = otherServerMovesB();
    act(a.id);
    expect(fsHooks.afterManifestRead).toBeUndefined(); // 割り込みが実際に走った
    expectBNotLost(outcome);
  });
  it('別のサーバーが書きかけの記録の一時ファイルを、こちらの書き込みで上書きしたり動かしたりしない', () => {
    mkdirSync(join(base, TRASH_DIR), { recursive: true });
    // 固定の名前の一時ファイルは、同時に書く 2 つの書き手で中身が混ざる。別の書き手の書きかけを置いておく。
    const othersTemporary = join(base, TRASH_DIR, 'trash-manifest.json.tmp');
    writeFileSync(othersTemporary, 'OTHER', 'utf8');
    writeMaterial('public/se/a.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    expect(readFileSync(othersTemporary, 'utf8')).toBe('OTHER');
    expect(listTrash(base).map((entry) => entry.id)).toEqual([a.id]);
  });
  it('記録の書き込みに失敗しても、記録の一時ファイルも鍵も残さない', () => {
    writeMaterial('public/se/a.mp3');
    fsHooks.failManifestWrite = true;
    expect(() => moveToTrash(base, 'public/se/a.mp3', 'se')).toThrow(HttpError);
    fsHooks.failManifestWrite = false;
    expect(readdirSync(join(base, TRASH_DIR)).filter((name) => name !== 'trash-manifest.json')).toEqual([]);
    expect(existsSync(join(base, 'public/se/a.mp3'))).toBe(true);
  });
  it('記録の一時ファイルを半端に書いてから失敗しても、その一時ファイルを残さない（失敗のたびに溜まらない）', () => {
    writeMaterial('public/se/a.mp3');
    fsHooks.partialManifestWrite = true;
    expect(() => moveToTrash(base, 'public/se/a.mp3', 'se')).toThrow(HttpError);
    fsHooks.partialManifestWrite = false;
    expect(readdirSync(join(base, TRASH_DIR)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(existsSync(join(base, 'public/se/a.mp3'))).toBe(true);
  });
  // 記録を書いた後の実体の削除と孤児の掃除は鍵の外で行う（大きな実体の削除の間、ほかの移動・復元を 409 で締め出さない）。
  it('全件の完全削除で実体を消している間も、別の移動は断られずに記録され、その実体は掃除で消えない', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    moveToTrash(base, 'public/se/a.mp3', 'se');
    const outcome: { entry?: { id: string }; error?: unknown } = {};
    fsHooks.duringTombstoneRemove = () => {
      try { outcome.entry = moveToTrash(base, 'public/se/b.mp3', 'se'); } catch (error) { outcome.error = error; }
    };
    expect(emptyTrash(base)).toEqual({ removed: 1 });
    expect(fsHooks.duringTombstoneRemove).toBeUndefined(); // 割り込みが実際に走った
    expect(outcome.error).toBeUndefined();
    expect(listTrash(base).map((entry) => entry.id)).toEqual([outcome.entry!.id]);
    expect(readFileSync(join(base, TRASH_DIR, outcome.entry!.id, 'b.mp3'), 'utf8')).toBe('data');
  });
});

/**
 * 記録や場所が読めない（無い＝ENOENT 以外の失敗）・中身が不正な時は、それを「無い」「空」と読み替えて書き換え・削除・上書きをしない。
 * 一時的な読み取りの失敗で空の記録を書くと、記録が失われ、続く孤児の掃除が全部の実体を消す。
 */
describe('記録や場所が読めない時は、書き換えも削除も上書きもしない', () => {
  const manifestFile = () => join(base, TRASH_DIR, 'trash-manifest.json');
  const manifestText = () => readFileSync(manifestFile(), 'utf8');
  const tombstones = () => readdirSync(join(base, TRASH_DIR)).filter((n) => /^[0-9a-f-]{36}$/i.test(n)).sort();
  const failing = (status: number) => expect.objectContaining({ status });
  const readFailsFor = (path: string) => { fsHooks.unreadable = (p) => p === path; };

  it('「空にする」の時に記録の読み取りが一時的に失敗したら、503 で何も消さず、記録も変えない', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    const b = moveToTrash(base, 'public/se/b.mp3', 'se');
    ageTombstone(a.id); ageTombstone(b.id);
    const before = manifestText();
    readFailsFor(manifestFile());
    expect(() => emptyTrash(base)).toThrow(failing(503));
    fsHooks.unreadable = undefined;
    expect(manifestText()).toBe(before);
    expect(tombstones()).toEqual([a.id, b.id].sort());
    expect(listTrash(base).map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('移す・戻す・素材の組の移す・戻すの時に記録が読めなければ 503 で、記録を書き換えず、実体も動かさない', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    const MAIN = '.harness/assets/' + 'c'.repeat(64) + '.wav';
    writeMaterial(MAIN, 'SOUND'); writeMaterial(MAIN + '.json', 'LEDGER');
    const fields = { companions: ['c'.repeat(64) + '.wav.json'], assetId: 'media-' + 'c'.repeat(24), displayName: '音.wav', mediaType: 'effect' };
    const bundle = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    writeMaterial('.harness/assets/' + 'd'.repeat(64) + '.wav', 'OTHER');
    writeMaterial('.harness/assets/' + 'd'.repeat(64) + '.wav.json', 'OTHER-LEDGER');
    const before = manifestText();
    readFailsFor(manifestFile());
    expect(() => moveToTrash(base, 'public/se/b.mp3', 'se')).toThrow(failing(503));
    expect(() => restoreFromTrash(base, a.id)).toThrow(failing(503));
    expect(() => restoreAssetBundleFromTrash(base, bundle.id)).toThrow(failing(503));
    expect(() => moveAssetBundleToTrash(base, '.harness/assets/' + 'd'.repeat(64) + '.wav',
      { ...fields, companions: ['d'.repeat(64) + '.wav.json'], assetId: 'media-' + 'd'.repeat(24) }, { link: false })).toThrow(failing(503));
    fsHooks.unreadable = undefined;
    expect(manifestText()).toBe(before);
    expect(tombstones()).toEqual([a.id, bundle.id].sort());
    expect(existsSync(join(base, 'public/se/b.mp3'))).toBe(true);
    expect(existsSync(join(base, 'public/se/a.mp3'))).toBe(false);
    expect(existsSync(join(base, '.harness/assets/' + 'd'.repeat(64) + '.wav'))).toBe(true);
  });

  it('不正な記録は退けて、移す・空にするが続けられる。退けた記録がある間は、記録に無い古い実体も「空にする」で消えない', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    ageTombstone(a.id);
    writeFileSync(manifestFile(), '{"version":1,"entries":[', 'utf8');
    const b = moveToTrash(base, 'public/se/b.mp3', 'se');
    expect(listTrash(base).map((e) => e.id)).toEqual([b.id]);
    expect(emptyTrash(base)).toEqual({ removed: 1 });
    // a は退けた記録にだけ載る。退けた記録が残る間は孤児とみなさない。
    expect(tombstones()).toEqual([a.id]);
    const aside = readdirSync(join(base, TRASH_DIR)).filter((n) => /^manifest\.broken-.+\.json$/.test(n));
    expect(aside.map((n) => readFileSync(join(base, TRASH_DIR, n), 'utf8'))).toEqual(['{"version":1,"entries":[']);
    // 退けた記録を片付けた後は、従来どおり古い孤児を回収する。
    rmSync(join(base, TRASH_DIR, aside[0]!));
    emptyTrash(base);
    expect(tombstones()).toEqual([]);
  });

  it('検証を通らない項目は書き換えでも生のまま残し、その tombstone を「空にする」の孤児の掃除で消さない', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    // 新しい版のアプリが書いた形（このアプリの検証を通らない項目）。実体は tombstone にある。
    const strangeId = randomUUID();
    const strange = { id: strangeId, kind: 'se', name: 'x.mp3', originalPath: 'public/se/x.mp3', deletedAt: 'next-format' };
    mkdirSync(join(base, TRASH_DIR, strangeId));
    writeFileSync(join(base, TRASH_DIR, strangeId, 'x.mp3'), 'KEEP', 'utf8');
    const stored = JSON.parse(manifestText()) as { entries: unknown[] };
    writeFileSync(manifestFile(), JSON.stringify({ ...stored, entries: [...stored.entries, strange] }), 'utf8');
    ageTombstone(a.id); ageTombstone(strangeId);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const b = moveToTrash(base, 'public/se/b.mp3', 'se');
      expect((JSON.parse(manifestText()) as { entries: unknown[] }).entries).toContainEqual(strange);
      expect(emptyTrash(base)).toEqual({ removed: 2 });
      expect(tombstones()).toEqual([strangeId]);
      expect(readFileSync(join(base, TRASH_DIR, strangeId, 'x.mp3'), 'utf8')).toBe('KEEP');
      expect((JSON.parse(manifestText()) as { entries: unknown[] }).entries).toEqual([strange]);
      expect(b.id).not.toBe(strangeId);
    } finally {
      warn.mockRestore();
    }
  });

  it('復元先の同じ名前のファイルが読めない時は、空いているとみなして上書きせず 503（記録もゴミ箱の実体も変えない）', () => {
    writeMaterial('public/se/a.mp3', 'OLD');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    writeMaterial('public/se/a.mp3', 'NEW');
    const before = manifestText();
    readFailsFor(join(base, 'public/se/a.mp3'));
    expect(() => restoreFromTrash(base, a.id)).toThrow(failing(503));
    fsHooks.unreadable = undefined;
    expect(readFileSync(join(base, 'public/se/a.mp3'), 'utf8')).toBe('NEW');
    expect(readFileSync(join(base, TRASH_DIR, a.id, 'a.mp3'), 'utf8')).toBe('OLD');
    expect(manifestText()).toBe(before);
  });

  it('素材の組の戻し先にある本体が読めない時は、無いとみなして上書きせず 503', () => {
    const MAIN = '.harness/assets/' + 'e'.repeat(64) + '.wav';
    writeMaterial(MAIN, 'SOUND'); writeMaterial(MAIN + '.json', 'LEDGER');
    const fields = { companions: ['e'.repeat(64) + '.wav.json'], assetId: 'media-' + 'e'.repeat(24), displayName: '音.wav', mediaType: 'effect' };
    const bundle = moveAssetBundleToTrash(base, MAIN, fields, { link: false });
    writeMaterial(MAIN, 'OTHER');
    readFailsFor(join(base, MAIN));
    expect(() => restoreAssetBundleFromTrash(base, bundle.id)).toThrow(failing(503));
    fsHooks.unreadable = undefined;
    expect(readFileSync(join(base, MAIN), 'utf8')).toBe('OTHER');
    expect(listTrash(base).map((e) => e.id)).toEqual([bundle.id]);
  });

  it('.trash の情報が読めない時は、無いとみなさずに 503 で断る（リンクの検査を素通りしない）', () => {
    writeMaterial('public/se/a.mp3');
    readFailsFor(join(base, TRASH_DIR));
    expect(() => moveToTrash(base, 'public/se/a.mp3', 'se')).toThrow(failing(503));
    fsHooks.unreadable = undefined;
    expect(existsSync(join(base, 'public/se/a.mp3'))).toBe(true);
  });
});

describe('不正に見えた記録を退ける前に読み直す', () => {
  it('1 回目だけ途中までしか読めなかった正しい記録は退けず、読み直した記録で続ける', () => {
    writeMaterial('public/se/a.mp3');
    writeMaterial('public/se/b.mp3');
    const a = moveToTrash(base, 'public/se/a.mp3', 'se');
    fsHooks.truncateManifestOnce = true;
    const b = moveToTrash(base, 'public/se/b.mp3', 'se');
    expect(fsHooks.truncateManifestOnce).toBe(false); // 途中までの読み取りが実際に起きた
    expect(listTrash(base).map((e) => e.id).sort()).toEqual([a.id, b.id].sort());
    expect(readdirSync(join(base, TRASH_DIR)).filter((n) => n.startsWith('manifest.broken-'))).toEqual([]);
  });
});
