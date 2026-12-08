import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SequenceDocument } from '../../core/sequence/model';
import { sequenceContentBytes } from '../../core/sequence/validate';
import { createImportedProject, type ImportedProjectFixture } from '../learning/__fixtures__/importedProject';
import { sequenceContentHash } from './store';
import { assetIdsUsedBy, compareWithVersion, listVersions, readVersionDocument, recordVersion, recordVersionInSaveLock, sequenceDocumentFiles, versionsReferencingAssets } from './versions';
import { sequenceAssetReferences } from '../../core/sequence/assetReferences';

// 版の目録（.harness/versions/index.json）の読み取りを、indexRead に入れた code の I/O エラーで失敗させる。
const fsFaults = vi.hoisted(() => ({ indexRead: null as string | null }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (fsFaults.indexRead && typeof args[0] === 'string' && /[\\/]versions[\\/]index\.json$/.test(args[0]))
      throw Object.assign(new Error(`${fsFaults.indexRead}: 読み取りに失敗しました`), { code: fsFaults.indexRead });
    return actual.readFileSync(...args);
  }) as typeof actual.readFileSync;
  return { ...actual, readFileSync, default: { ...actual, readFileSync } };
});

let fixture: ImportedProjectFixture;
beforeEach(async () => { fixture = await createImportedProject(); });
afterEach(() => { fsFaults.indexRead = null; fixture.cleanup(); });

const editCaption = (document: SequenceDocument, text: string): SequenceDocument => {
  const next = structuredClone(document);
  const clip = next.clips.find(item => item.content.kind === 'telop')!;
  if (clip.content.kind !== 'telop') throw new Error('unreachable');
  clip.content = { ...clip.content, data: { ...clip.content.data, text } };
  next.revision += 1;
  return next;
};
const versionsDir = () => join(fixture.dir, '.harness', 'versions');

describe('版の記録（.harness/versions の自前の控え＋目録）', () => {
  it('記録した版を新しい順に返し、中身は同じ文書に戻る（圧縮した JSON の控え）', () => {
    const first = recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })!;
    const edited = editCaption(fixture.document, '直した');
    const second = recordVersion(fixture.dir, { kind: 'ai', document: edited, operations: ['update-clip'] })!;
    expect(listVersions(fixture.dir).map(entry => entry.id)).toEqual([second.id, first.id]);
    expect(second).toMatchObject({ kind: 'ai', operations: ['update-clip'], revision: edited.revision, contentHash: sequenceContentHash(edited),
      counts: { clips: 0, captions: 1, audio: 0, other: 0 } });
    expect(sequenceContentBytes(readVersionDocument(fixture.dir, second.id))).toBe(sequenceContentBytes(edited));
    expect(sequenceContentBytes(readVersionDocument(fixture.dir, first.id))).toBe(sequenceContentBytes(fixture.document));
  });
  it('置き場には目録と文書の控えだけ。素材・プロキシ・波形・書き出し物は入れない', () => {
    recordVersion(fixture.dir, { kind: 'manual', document: fixture.document });
    const files = readdirSync(versionsDir()).sort();
    expect(files).toEqual([`${sequenceContentHash(fixture.document)}.json.gz`, 'index.json'].sort());
    const stored = JSON.parse(gunzipSync(readFileSync(join(versionsDir(), files.find(file => file.endsWith('.gz'))!))).toString('utf8'));
    expect(Object.keys(stored).sort()).toEqual(Object.keys(fixture.document).sort());
  });
  it('中身が前の版と同じなら新しい版を作らない。名前を付けた版は同じ中身でも残す（控えは共有）', () => {
    const first = recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })!;
    expect(recordVersion(fixture.dir, { kind: 'manual', document: { ...fixture.document, revision: 9 } })).toBeNull();
    const named = recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })!;
    expect(listVersions(fixture.dir).map(entry => entry.id)).toEqual([named.id, first.id]);
    expect(named).toMatchObject({ label: '初稿', counts: { clips: 0, captions: 0, audio: 0, other: 0 } });
    expect(readdirSync(versionsDir()).filter(file => file.endsWith('.gz'))).toHaveLength(1);
  });
  it('最初の記録の前の状態（before）を「記録の開始」として残し、件数はそこからの違いで数える', () => {
    const edited = editCaption(fixture.document, '直した');
    recordVersion(fixture.dir, { kind: 'manual', document: edited, before: { document: fixture.document, contentHash: sequenceContentHash(fixture.document) } });
    const [latest, start] = listVersions(fixture.dir);
    expect(start).toMatchObject({ kind: 'start', contentHash: sequenceContentHash(fixture.document) });
    expect(latest).toMatchObject({ kind: 'manual', counts: { captions: 1 } });
  });
  it('前の版と before が食い違う（外で書き換わった）時は、before を「外部」の版として挟む', () => {
    recordVersion(fixture.dir, { kind: 'manual', document: fixture.document });
    const outside = editCaption(fixture.document, '外で直した');
    const mine = editCaption(outside, '手で直した');
    // 保存の節目（保存の鍵の中で、保存が確かめた直前の中身を before に渡す経路）。
    recordVersionInSaveLock(fixture.dir, { kind: 'manual', document: mine, before: { document: outside, contentHash: sequenceContentHash(outside) } });
    expect(listVersions(fixture.dir).map(entry => entry.kind)).toEqual(['manual', 'external', 'manual']);
    expect(listVersions(fixture.dir)[1]!.counts.captions).toBe(1);
  });
  it('名前を付けた版の後の保存では、履歴にある直前の中身を「外部」として挟まない', () => {
    const saved = recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })!;
    const draft = editCaption(fixture.document, '名前を付けた下書き');
    recordVersion(fixture.dir, { kind: 'named', label: '下書き', document: draft, before: { document: fixture.document, contentHash: saved.contentHash } });
    // 名前の後にもう少し直して保存。直前の保存済みの中身（最初の版）は履歴にあるので挟まない。
    recordVersion(fixture.dir, { kind: 'manual', document: editCaption(draft, '仕上げ'), before: { document: fixture.document, contentHash: saved.contentHash } });
    expect(listVersions(fixture.dir).map(entry => entry.kind)).toEqual(['manual', 'named', 'manual']);
    expect(listVersions(fixture.dir)[0]!.counts.captions).toBe(1);
  });
  it('手での保存は 5 分の間のものを 1 つのまとまりにする（自動保存で版が溢れない）。件数はまとまりの前からの違い', () => {
    const t0 = new Date('2026-12-01T10:00:00Z');
    const before = { document: fixture.document, contentHash: sequenceContentHash(fixture.document) };
    const a = editCaption(fixture.document, 'a');
    const first = recordVersion(fixture.dir, { kind: 'manual', document: a, operations: ['update-clip'], before, now: t0 })!.id;
    const b = structuredClone(a); b.clips.find(clip => clip.content.kind === 'video')!.name = '映像を改名'; b.revision += 1;
    recordVersion(fixture.dir, { kind: 'manual', document: b, operations: ['move'], before: { document: a, contentHash: sequenceContentHash(a) },
      now: new Date(t0.getTime() + 4 * 60_000) });
    let entries = listVersions(fixture.dir);
    expect(entries.map(entry => entry.kind)).toEqual(['manual', 'start']);
    expect(entries[0]).toMatchObject({ operations: ['update-clip', 'move'], contentHash: sequenceContentHash(b), counts: { clips: 1, captions: 1 } });
    expect(entries[0]!.id).toBe(first);
    // まとまりの始まりから 5 分を過ぎた保存は新しい版。AI の版はまとめない。
    const c = editCaption(b, 'c');
    recordVersion(fixture.dir, { kind: 'manual', document: c, before: { document: b, contentHash: sequenceContentHash(b) }, now: new Date(t0.getTime() + 6 * 60_000) });
    const d = editCaption(c, 'd');
    recordVersion(fixture.dir, { kind: 'ai', document: d, before: { document: c, contentHash: sequenceContentHash(c) }, now: new Date(t0.getTime() + 6.5 * 60_000) });
    entries = listVersions(fixture.dir);
    expect(entries.map(entry => entry.kind)).toEqual(['ai', 'manual', 'manual', 'start']);
    expect(readdirSync(versionsDir()).filter(file => file.endsWith('.gz'))).toHaveLength(4);
  });
  it('名前の無い版は上限を超えた古い物から消し、名前を付けた版は残す。使われなくなった控えも消す', () => {
    let document = fixture.document;
    const named = recordVersion(fixture.dir, { kind: 'named', label: '残す', document })!;
    for (let i = 0; i < 5; i++) { document = editCaption(document, `版${i}`); recordVersion(fixture.dir, { kind: 'manual', document }, { keep: 3, mergeMs: 0 }); }
    const entries = listVersions(fixture.dir);
    expect(entries.filter(entry => entry.kind === 'manual')).toHaveLength(3);
    expect(entries.at(-1)!.id).toBe(named.id);
    const referenced = new Set(entries.map(entry => `${entry.contentHash}.json.gz`));
    expect(readdirSync(versionsDir()).filter(file => file.endsWith('.gz')).every(file => referenced.has(file))).toBe(true);
    expect(readdirSync(versionsDir()).filter(file => file.endsWith('.gz'))).toHaveLength(4);
  });
  it('目録が壊れていたら脇へ退けて記録し直す（保存を止めない）', () => {
    mkdirSync(versionsDir(), { recursive: true });
    writeFileSync(join(versionsDir(), 'index.json'), '{broken');
    const entry = recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })!;
    expect(listVersions(fixture.dir).map(item => item.id)).toEqual([entry.id]);
    expect(readdirSync(versionsDir()).some(file => file.startsWith('broken-'))).toBe(true);
  });
  // 読めない（I/O の失敗）を「壊れている」と取り違えると、空の目録で記録し直し、片付けが名前付きの版の控えまで消す。
  it('目録の読み取りが一時的に失敗（EIO）した記録は失敗し、目録も控えも変えない（名前付きの版の控えが残り、次の記録で履歴が元のまま続く）', () => {
    const named = recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })!;
    const files = readdirSync(versionsDir()).sort(), index = readFileSync(join(versionsDir(), 'index.json'), 'utf8');
    fsFaults.indexRead = 'EIO';
    expect(() => recordVersion(fixture.dir, { kind: 'manual', document: editCaption(fixture.document, '読めない間') })).toThrow(expect.objectContaining({ code: 'EIO' }));
    fsFaults.indexRead = null;
    expect(readdirSync(versionsDir()).sort()).toEqual(files);
    expect(readFileSync(join(versionsDir(), 'index.json'), 'utf8')).toBe(index);
    const next = recordVersion(fixture.dir, { kind: 'manual', document: editCaption(fixture.document, '読めた後') })!;
    expect(listVersions(fixture.dir).map(entry => entry.id)).toEqual([next.id, named.id]);
  });
  it('中身が不正な目録は控えごと broken-* へ退け、控えを消さない', () => {
    const named = recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })!;
    writeFileSync(join(versionsDir(), 'index.json'), '{broken');
    const entry = recordVersion(fixture.dir, { kind: 'manual', document: editCaption(fixture.document, '退けた後') })!;
    expect(listVersions(fixture.dir).map(item => item.id)).toEqual([entry.id]);
    const aside = readdirSync(versionsDir()).filter(name => name.startsWith('broken-'));
    expect(aside).toHaveLength(1);
    expect(readdirSync(join(versionsDir(), aside[0]!)).sort()).toEqual([`${named.contentHash}.json.gz`, 'index.json'].sort());
    expect(readFileSync(join(versionsDir(), aside[0]!, 'index.json'), 'utf8')).toBe('{broken');
  });
  it('一覧を読むだけでは、不正な目録を退けない', () => {
    mkdirSync(versionsDir(), { recursive: true });
    writeFileSync(join(versionsDir(), 'index.json'), '{broken');
    expect(listVersions(fixture.dir)).toEqual([]);
    expect(readdirSync(versionsDir())).toEqual(['index.json']);
    expect(readFileSync(join(versionsDir(), 'index.json'), 'utf8')).toBe('{broken');
  });
  // 鍵の外で読んだ保存前の中身は、鍵を取るまでに別のサーバーの保存で古くなりうる（間に完全削除された素材を指す行を足さない）。
  it('保存の鍵の外からの記録は、ディスクの保存済みの中身が保存前の中身と違えば、保存前の中身を挟まない', () => {
    const stale = editCaption(fixture.document, '古い保存前');
    const entry = recordVersion(fixture.dir, { kind: 'named', label: '名前', document: editCaption(fixture.document, '今'),
      before: { document: stale, contentHash: sequenceContentHash(stale) } })!;
    expect(listVersions(fixture.dir).map(item => item.contentHash)).toEqual([entry.contentHash]);
  });
  it('置き場がリンクなら書かない', () => {
    const elsewhere = join(fixture.root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, versionsDir());
    expect(() => recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })).toThrow('版の履歴の保存先');
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(versionsDir());
  });
  it('比べる: 版と今の文書の違いを種類ごとの言葉にする', () => {
    const first = recordVersion(fixture.dir, { kind: 'manual', document: fixture.document })!;
    const now = editCaption(fixture.document, '今の字幕');
    const result = compareWithVersion(fixture.dir, first.id, now);
    expect(result.counts).toEqual({ clips: 0, captions: 1, audio: 0, other: 0 });
    expect(result.lines).toEqual([expect.stringMatching(/^字幕: 1 件変更（「.+」）$/)]);
  });
  it('無い版を読むと断る', () => {
    expect(() => readVersionDocument(fixture.dir, 'missing')).toThrow('指定した版が見つかりません');
  });
  it('素材ごとに、素材を使う版を新しい順に返す。使わない版と、控えが無い（戻せない）版は除く', () => {
    const assetId = 'se-beep.mp3';
    const without = structuredClone(fixture.document);
    without.assets = without.assets.filter(asset => asset.id !== assetId);
    without.clips = without.clips.filter(clip => !('assetId' in clip.content) || clip.content.assetId !== assetId);
    without.revision += 1;
    const uses = recordVersion(fixture.dir, { kind: 'named', label: '使う', document: fixture.document })!;
    recordVersion(fixture.dir, { kind: 'named', label: '使わない', document: without });
    const lost = recordVersion(fixture.dir, { kind: 'named', label: '控えが消えた', document: editCaption(fixture.document, '消える') })!;
    const ids = (assetIds: string[]) => [...versionsReferencingAssets(fixture.dir, assetIds)].map(([assetId, entries]) => [assetId, entries.map(entry => entry.id)]);
    expect(ids([assetId])).toEqual([[assetId, [lost.id, uses.id]]]);
    rmSync(join(versionsDir(), `${lost.contentHash}.json.gz`));
    expect(ids([assetId, 'not-used'])).toEqual([[assetId, [uses.id]], ['not-used', []]]);
    expect(ids([])).toEqual([]);
  });
  it('文書が使う素材 ID の見積もりは、素材一覧に無くても文書のどこかが指す ID（カット履歴の復元元など）を含む', () => {
    const document = structuredClone(fixture.document) as SequenceDocument & { cutArchive?: unknown };
    document.cutArchive = { entries: [{ id: 'c1', clips: [], sourceRecovery: { sources: [{ assetId: 'gone-asset', streamIndex: 0, start: { num: 0, den: 1 }, end: { num: 1, den: 1 } }] } }] } as never;
    const used = assetIdsUsedBy(document);
    expect(used.has('gone-asset')).toBe(true);
    expect(sequenceAssetReferences(document, 'gone-asset').length).toBeGreaterThan(0);
    for (const asset of fixture.document.assets) expect(used.has(asset.id)).toBe(true);
  });
  it('文書が使う素材 ID の見積もりは、sequenceAssetReferences が見つける ID を参照の種類ごとに全部含む', () => {
    type Loose = Record<string, unknown>;
    const loose = (document: SequenceDocument) => document as unknown as Loose;
    const zero = { num: 0, den: 1 }, one = { num: 1, den: 1 };
    /** 素材一覧と、元のクリップの素材を指す欄を外した文書（見積もりが素材一覧から ID を拾わないように）。 */
    const bare = () => { const document = structuredClone(fixture.document); document.assets = []; document.clips = []; document.transcripts = []; return document; };
    const baseClip = (patch: Loose) => ({ ...structuredClone(fixture.document.clips[0]!), id: `clip-${Object.keys(patch).join('-')}`, name: '見本', ...patch }) as never;
    const asset = (id: string, extra: Loose = {}) => ({ ...structuredClone(fixture.document.assets[0]!), id, ...extra }) as never;
    const samples: Array<[string, string, (document: SequenceDocument) => void]> = [
      ['content.assetId', 'ref-content', document => { document.clips.push(baseClip({ content: { kind: 'video', assetId: 'ref-content', streamIndex: 0 } })); }],
      ['componentAssetId', 'ref-component', document => { document.clips.push(baseClip({ content: { kind: 'telop', data: {}, componentAssetId: 'ref-component' } })); }],
      ['anchor.sourceAssetId', 'ref-anchor', document => { document.clips.push(baseClip({ anchor: { kind: 'source', sourceAssetId: 'ref-anchor', streamIndex: 0, sourceStart: zero } })); }],
      ['visual.lut.assetId', 'ref-lut', document => { document.clips.push(baseClip({ visual: { lut: { assetId: 'ref-lut' } } })); }],
      ['legacyMainRole.witnesses', 'ref-witness', document => { document.clips.push(baseClip({ legacyMainRole: { witnesses: [{ assetId: 'ref-witness' }] } })); }],
      ['legacyCaptionContinuity.witnesses', 'ref-caption-witness', document => { document.clips.push(baseClip({ legacyCaptionContinuity: { witnesses: [{ assetId: 'ref-caption-witness' }] } })); }],
      ['transcripts', 'ref-transcript', document => { document.transcripts.push({ assetId: 'ref-transcript', streamIndex: 0 } as never); }],
      ['rendering.telopComponentAssetId', 'ref-telop-component', document => { document.rendering = { ...(document.rendering ?? {}), telopComponentAssetId: 'ref-telop-component' } as never; }],
      ['rendering.imageComponentAssetId', 'ref-image-component', document => { document.rendering = { ...(document.rendering ?? {}), imageComponentAssetId: 'ref-image-component' } as never; }],
      ['cutArchive.clips', 'ref-archived', document => { loose(document).cutArchive = { entries: [{ id: 'c1', clips: [baseClip({ content: { kind: 'audio', assetId: 'ref-archived', streamIndex: 0 } })] }] }; }],
      ['cutArchive.sourceRecovery', 'ref-recovery', document => { loose(document).cutArchive = { entries: [{ id: 'c2', clips: [], sourceRecovery: { sources: [{ assetId: 'ref-recovery', streamIndex: 0, start: zero, end: one }] } }] }; }],
      ['speed.source.assetId', 'ref-speed', document => { document.clips.push(baseClip({ speed: { source: { assetId: 'ref-speed' } } })); }],
      ['insertOwnSpeed.source.assetId', 'ref-insert-speed', document => { document.clips.push(baseClip({ insertOwnSpeed: { source: { assetId: 'ref-insert-speed' } } })); }],
      ['rendering.staticFiles（旧部品が名前で読む）', 'ref-static', document => {
        document.rendering = { ...(document.rendering ?? {}), staticFiles: { 'images/sample-logo.png': 'ref-static' } } as never;
        document.clips.push(baseClip({ content: { kind: 'telop', data: { props: { src: 'images/sample-logo.png' } } } }));
      }],
      ['legacy.primaryAssetId', 'ref-primary', document => { loose(document).legacy = { ...(loose(document).legacy as Loose | undefined), primaryAssetId: 'ref-primary' }; }],
      ['origin.from', 'ref-origin', document => { document.assets.push(asset('fixed', { origin: { kind: 'audio-fix', from: 'ref-origin' } })); }],
    ];
    for (const [kind, id, build] of samples) {
      const document = bare();
      build(document);
      expect(sequenceAssetReferences(document, id).length, `見本が ${kind} の参照になっていない`).toBeGreaterThan(0);
      expect(assetIdsUsedBy(document).has(id), `${kind} の ID を見積もりが拾わない`).toBe(true);
    }
  });
  it('文書が使うファイルは素材一覧の場所だけ。描画部品の素材対応表の値（素材 ID）はファイルとして数えない', () => {
    const document = structuredClone(fixture.document);
    const asset = document.assets[0]!;
    document.rendering = { telopBottomOffset: null, telopFontSize: null, staticFiles: { 'se/beep.mp3': asset.id } };
    expect([...sequenceDocumentFiles(document)].sort()).toEqual(document.assets.map(item => item.file).sort());
    expect(sequenceDocumentFiles(document).has(asset.id)).toBe(false);
  });
  it('別の処理が本体の保存の鍵を持つ間は、目録も控えも変えずに断る（2 つのサーバーが同じ案件を開いた時の控えの消失を防ぐ）', () => {
    mkdirSync(versionsDir(), { recursive: true });
    const lock = join(fixture.dir, '.harness', 'sequence.save.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), nonce: 'other' }));
    expect(() => recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })).toThrow(/別の保存が進行中/);
    expect(existsSync(join(versionsDir(), 'index.json'))).toBe(false);
    expect(readdirSync(versionsDir())).toEqual([]);
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
    expect(recordVersion(fixture.dir, { kind: 'named', label: '初稿', document: fixture.document })).not.toBeNull();
    expect(existsSync(lock)).toBe(false);
  });
});
