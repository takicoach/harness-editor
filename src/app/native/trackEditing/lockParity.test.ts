import { describe, expect, it } from 'vitest';
import type { SequenceDocument } from '../../../core/sequence/model';
import type { ActionId } from '../keymap/actions';
import { buildLibraryPlacement, buildMediaPlacement, libraryTemplateTrack, type LibraryTarget } from '../library/placement';
import { NO_MARKS, type InOutMarks } from './inOut';
import { trackKeyEffect } from './keyEffect';
import { NO_TARGET_OVERRIDES, type TargetOverrides } from './trackTargets';
import { NO_LOCKS } from './trackLock';
import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { F0 } from '../../../core/sequence/rippleScope.fixture';
import { serializeSequence } from '../../../core/sequence/validate';
import { scopedRippleCommand, scopedRipplePlan } from './rippleLockPlan';
import { unlockedSide } from './lockAdjust';
import { labDocument, withBrollAudio, withGapTelop, withMusic, withV2, withoutMain } from './__fixtures__/lab';
/** 第 3 段 c の前の出力を写しに固定する（T1 で書き、T6 で鍵を渡した形と照合する。設計 §4(b) の「鍵が無い間は今と同じ」）。写しは -u で書き直さない。 */
const SHAPES: Record<string, () => SequenceDocument> = {
  main: () => withMusic(labDocument()),                                         // 主の記録あり
  project: () => withoutMain(withV2(withMusic(labDocument()))),                 // 動画から作った形（主の記録なし・BGM・B ロール）
  broll: () => withBrollAudio(withoutMain(withV2(withMusic(labDocument())))),   // 素材置場から置いた音付きの B ロール（V2 と A3 がリンク）
  gap: () => withoutMain(withGapTelop(withMusic(labDocument()))),               // 主の段の隙間に図形
};
const IDS: ActionId[] = ['add-edit', 'add-edit-all', 'clear-selection', 'ripple-delete-selection', 'lift', 'extract', 'trim-prev-to-playhead', 'trim-next-to-playhead', 'go-prev-edit', 'go-next-edit'];
const OVERRIDES: TargetOverrides[] = [new Map(), new Map([['a1', false]]), new Map([['v2', true]])];
const MARKS: InOutMarks[] = [NO_MARKS, { inFrame: 400, outFrame: 799 }];
const counter = () => { let n = 0; return () => `id-${++n}`; };
function keyRows(doc: SequenceDocument): string[] {
  const rows: string[] = [];
  for (const id of IDS) for (const frame of [300, 1250]) for (const selected of [[], ['a-v'], ['overlay']]) for (const targetOverrides of OVERRIDES) for (const marks of MARKS) {
    // 段5bで追加した対象指定の抽出は個別に試験する。歴史的な写しの抽出は未指定時の出力と照合する。
    const effect=trackKeyEffect(id,{document:doc,frame,selected,range:null,marks,zoom:1,minZoom:0.1,
      targetOverrides:id==='extract'?NO_TARGET_OVERRIDES:targetOverrides,locks:NO_LOCKS});
    rows.push(`${id} f${frame} s[${selected}] o${JSON.stringify([...targetOverrides])} m${marks.inFrame} → ${JSON.stringify(effect)}`);
  }
  return rows;
}
function placementRows(doc: SequenceDocument): string[] {
  const rows: string[] = [];
  for (const assetId of ['clipA', 'clipB']) for (const at of [0, 450, 1300]) for (const track of [undefined, ...doc.tracks.map(t => t.id)])
    rows.push(`${assetId} @${at} ${track ?? '-'} → ${JSON.stringify(buildMediaPlacement(doc, doc.assets.find(a => a.id === assetId)!, at, track, { locked: NO_LOCKS }, counter()))}`);
  return rows;
}
/** 素材置場の 2 関数（置く命令の組み立て・モーションの段選び）。モーション（部品付き）・効果音・BGM を、置く時刻×落とす段×段の種類の指定で並べる。 */
const COMPONENT = { id: 'component', kind: 'component' as const, file: 'c.mjs', name: '部品', fingerprint: 'f', streams: [], textStyleCatalog: { source: 'installed' as const, entries: [{ id: 1, name: 'モーション' }] } };
const LIBRARY_TARGETS: Array<[LibraryTarget, 'clipA' | 'component']> = [
  [{ kind: 'template', item: { key: 'tpl:p:1', packId: 'p', template: 1, name: 'モーション', group: 'g', use: '', preview: '', sample: '見本', durationSec: 7 } }, 'component'],
  [{ kind: 'media', item: { key: 'se:x', kind: 'se', name: '効果音', desc: '', file: 'x.wav', fingerprint: 'fx', durationSec: 2 } }, 'clipA'],
  [{ kind: 'media', item: { key: 'bgm:y', kind: 'bgm', name: 'BGM', desc: '', file: 'y.wav', fingerprint: 'fy', durationSec: 30 } }, 'clipA'],
];
function libraryRows(doc: SequenceDocument, locks: ReadonlySet<string>): string[] {
  const withComponent = { ...doc, assets: [...doc.assets, COMPONENT] }, rows: string[] = [];
  for (const [target, assetId] of LIBRARY_TARGETS) for (const at of [0, 450, 1300]) for (const track of [undefined, ...doc.tracks.map(t => t.id)]) for (const kind of [undefined, 'audio' as const, 'visual' as const]) {
    const asset = withComponent.assets.find(a => a.id === assetId)!;
    rows.push(`${target.item.key} @${at} ${track ?? '-'} ${kind ?? '-'} → ${JSON.stringify(buildLibraryPlacement(withComponent, asset, target, at, track, counter(), locks, kind))}`);
    if (target.kind === 'template') rows.push(`${target.item.key} @${at} ${track ?? '-'} track → ${libraryTemplateTrack(withComponent, target.item, at, track, locks)}`);
  }
  return rows;
}
describe.each(Object.keys(SHAPES))('鍵が 1 つも無い間は第 3 段 c の前と同じ（%s）', shape => {
  it('キー操作（⌘K・⌘⇧K・⌫・⌥⌫・リフト・抽出・Q・W・↑↓）', () => expect(keyRows(SHAPES[shape]!())).toMatchSnapshot());
  it('素材を置く段選び', () => expect(placementRows(SHAPES[shape]!())).toMatchSnapshot());
  it('素材置場の置く命令・モーションの段選び（鍵なし）', () => expect(libraryRows(SHAPES[shape]!(), NO_LOCKS)).toMatchSnapshot());
  it('素材置場の 2 関数は、関係のない鍵（文書に無い段）があっても鍵なしと同じ出力', () => {
    const doc = SHAPES[shape]!();
    expect(libraryRows(doc, new Set(['no-such-track']))).toEqual(libraryRows(doc, NO_LOCKS));
  });
});

it('passes the selected track scope from the Extract key to the editing command',()=>{
  const document=withMusic(labDocument());
  const effect=trackKeyEffect('extract',{document,frame:300,selected:[],range:null,marks:{inFrame:60,outFrame:150},
    zoom:1,minZoom:.1,targetOverrides:new Map([['a2',false]]),locks:NO_LOCKS});
  expect(effect).toMatchObject({kind:'command',command:{type:'ripple-delete',startFrame:60,endFrame:151,
    preserveTrackIds:expect.arrayContaining(['a2'])}});
});

describe('第3段dの追加基準（既存8snapshotは更新しない）', () => {
  it('鍵なしの命令は同じ参照で返す', () => {
    const command: SequenceCommand = { type: 'ripple-delete', startFrame: 30, endFrame: 60 };
    expect(unlockedSide(F0(), command, NO_LOCKS).command).toBe(command);
    expect(scopedRippleCommand(F0(), command, NO_LOCKS)).toBe(command);
    const plan = { command };expect(scopedRipplePlan(F0(), plan, NO_LOCKS)).toBe(plan);
  });
  it('空scopeと省略は旧文書の核出力と同じbytes（新metadataを足さない）', () => {
    const d = F0(), command: SequenceCommand = { type: 'ripple-delete', startFrame: 30, endFrame: 60 };
    const old = applySequenceCommand(d, command), empty = applySequenceCommand(d, { ...command, preserveTrackIds: [] } as SequenceCommand);
    expect(serializeSequence(empty)).toBe(serializeSequence(old)); expect(empty.schemaVersion).toBe(2);
    expect('rippleCompletion' in empty).toBe(false);
  });
});
