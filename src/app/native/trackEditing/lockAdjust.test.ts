import { describe, expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import type { SequenceClip, SequenceDocument } from '../../../core/sequence/model';
import { rational as r } from '../../../core/sequence/time';
import { ALL_LOCKED_NOTICE, keptDeleteNotice, keptMoveNotice, keptSplitNotice, lockedPlan, redirectLockedDrop, unlockedSide } from './lockAdjust';
import { NO_LOCKS, checkLockedCommands, lockedChangeNotice } from './trackLock';
import { buildMediaPlacement, mediaPlacementDuration } from '../library/placement';
import { labDocument, layout, throughServer, withBrollAudio, withMusic, withV2, withoutMain } from './__fixtures__/lab';
/** 動画から作った形: v1・a1（a-v/a-a・b-v/b-a がリンク。主の記録なし）、a2 に BGM、v2 の B ロールと a3 の音がリンク。 */
const project = () => withBrollAudio(withoutMain(withV2(withMusic(labDocument()))));
const held = (...ids: string[]) => new Set(ids);
/** 組み替えた命令が共通の検査を通り、サーバーと同じ受け口を通した後もロック中の段の並びが同じことを見て、後の文書を返す（計画「組み替えと共通の検査の関係」1）。 */
function passes(doc: SequenceDocument, command: SequenceCommand, locks: ReadonlySet<string>): SequenceDocument {
  expect(checkLockedCommands(doc, [command], locks)).toBeNull();
  const after = throughServer(doc, command).after;
  for (const id of locks) expect(layout(after, id)).toEqual(layout(doc, id));
  return after;
}
/** a-a（原音）の使用箇所に追従する字幕（t1・30〜60）。 */
function withFollowingTelop(doc: SequenceDocument): SequenceDocument {
  const next = structuredClone(doc); next.tracks.push({ id: 't1', kind: 'visual', name: '字幕', enabled: true });
  next.clips.push({ id: 'cap', name: '字幕', trackId: 't1', startFrame: 30, durationFrames: 30, clock: { offset: r(0), rate: r(1), duration: r(30) }, content: { kind: 'telop', data: { text: 'x' } },
    anchor: { kind: 'source', role: 'speech', sourceAssetId: 'clipA', clipOccurrenceId: 'a-a', sourceStart: r(1), sourceEnd: r(2) } } as SequenceClip);
  return next;
}
/** 独立速度の挿入クリップの組（core/sequence/insertOwnSpeed.test.ts の ownFixture と同じ形を登録した物）。映像 iv・原音 ia。 */
function insertOwnPair(): SequenceDocument {
  const doc: SequenceDocument = { schemaVersion: 2, id: 'own', name: '挿入', revision: 0, fps: r(1), resolution: { width: 320, height: 180 }, sequenceEndFrame: 10, background: '#000', ducking: { enabled: false, strength: 'mid' }, transcripts: [], transitions: [],
    assets: [{ id: 'asset', kind: 'media', name: '素材', file: 'media/test.mp4', fingerprint: 'private', streams: [{ index: 0, kind: 'video', codec: 'h264', duration: r(100), frameRate: r(30), width: 320, height: 180 }, { index: 1, kind: 'audio', codec: 'aac', duration: r(100), sampleRate: 48000, channels: 2 }] }],
    tracks: [{ id: 'v', kind: 'visual', name: '映像', enabled: true }, { id: 'a', kind: 'audio', name: '原音', enabled: true }],
    clips: [{ id: 'iv', trackId: 'v', name: '挿入映像', startFrame: 5, durationFrames: 5, linkGroupId: 'pair', clock: { offset: r(-2), rate: r(2), duration: r(40) }, content: { kind: 'video', assetId: 'asset', streamIndex: 0, sourceIn: r(10), rate: r(5) } },
      { id: 'ia', trackId: 'a', name: '挿入原音', startFrame: 5, durationFrames: 5, linkGroupId: 'pair', clock: { offset: r(-3), rate: r(3), duration: r(50) }, content: { kind: 'audio', assetId: 'asset', streamIndex: 1, sourceIn: r(10), rate: r(5), role: 'speech', loop: false, settings: { gainDb: -2, muted: false, fadeInFrames: 3, fadeOutFrames: 4 } } }] };
  return applySequenceCommand(doc, { type: 'register-native-insert-own-speed', clipId: 'iv', linked: true } as SequenceCommand);
}
describe('ロックしていない側だけ（H10-5・OP45）', () => {
  it('⌘K: 原音がロック中なら映像だけを切る（linked:false）。残した段の名前を返す', () => {
    const doc = project(), out = unlockedSide(doc, { type: 'split', clipIds: ['a-v'], frame: 300 }, held('a1'));
    expect(out).toEqual({ command: { type: 'split', clipIds: ['a-v'], frame: 300, linked: false }, kept: ['A1'] });
    expect(layout(passes(doc, out.command!, held('a1')), 'v1')).toEqual([[0, 300, 0], [300, 1200, 300], [1200, 2400, 0]]);
  });
  it('⌫ と移動も同じ（消す・動かすのは映像だけ）', () => {
    const doc = project(), del = unlockedSide(doc, { type: 'delete', clipIds: ['a-v'] }, held('a1')), mv = unlockedSide(doc, { type: 'move', clipIds: ['b-v'], deltaFrames: 30 }, held('a1'));
    expect([del.command, mv.command, del.kept, mv.kept]).toEqual([{ type: 'delete', clipIds: ['a-v'], linked: false }, { type: 'move', clipIds: ['b-v'], deltaFrames: 30, linked: false }, ['A1'], ['A1']]);
    expect([layout(passes(doc, del.command!, held('a1')), 'v1'), layout(passes(doc, mv.command!, held('a1')), 'v1')]).toEqual([[[1200, 2400, 0]], [[0, 1200, 0], [1230, 2430, 0]]]);
  });
  it('⌘⇧K（並べた全部）: ロック中の V1 を外し、ほかは切る（OP45）。B ロールの組はロックしていないので一緒に切る', () => {
    const doc = project(), out = unlockedSide(doc, { type: 'split', clipIds: ['a-v', 'a-a', 'music', 'overlay', 'overlay-a'], frame: 300 }, held('v1'));
    expect(out).toEqual({ command: { type: 'split', clipIds: ['a-a', 'music', 'overlay', 'overlay-a'], frame: 300, linked: false }, kept: ['V1'] });
    expect(layout(passes(doc, out.command!, held('v1')), 'a3')).toEqual([[100, 300, 0], [300, 700, 200]]);
  });
  it('音付きの B ロール: A3 がロック中なら V2 だけを切る', () => {
    const doc = project(), out = unlockedSide(doc, { type: 'split', clipIds: ['overlay'], frame: 300 }, held('a3'));
    expect(out).toEqual({ command: { type: 'split', clipIds: ['overlay'], frame: 300, linked: false }, kept: ['A3'] });
    expect(layout(passes(doc, out.command!, held('a3')), 'v2')).toEqual([[100, 300, 0], [300, 700, 200]]);
  });
  it('束（リフト）: ロック中のクリップの trim を外し、split からロック中を外す。ロックしていない側に何も残らなければ null', () => {
    const doc = project(), lift: SequenceCommand = { type: 'batch', commands: [{ type: 'delete', clipIds: ['music'], linked: false }, { type: 'trim', clipId: 'a-a', edge: 'end', frame: 400, linked: false }, { type: 'split', clipIds: ['a-v', 'a-a'], frame: 800 }] };
    const out = unlockedSide(doc, lift, held('a1'));
    expect(out).toEqual({ command: { type: 'batch', commands: [{ type: 'delete', clipIds: ['music'], linked: false }, { type: 'split', clipIds: ['a-v'], frame: 800, linked: false }] }, kept: ['A1'] });
    expect(layout(passes(doc, out.command!, held('a1')), 'v1')).toEqual([[0, 800, 0], [800, 1200, 800], [1200, 2400, 0]]);
    expect(unlockedSide(doc, { type: 'split', clipIds: ['a-a'], frame: 300 }, held('a1'))).toEqual({ command: null, kept: ['A1'] });
  });
  it('鍵が空・関係の無い段の鍵・相手がかからない分割では、渡した命令と同じ物を返す（D3）', () => {
    const doc = project(), split: SequenceCommand = { type: 'split', clipIds: ['a-v'], frame: 300 }, ripple: SequenceCommand = { type: 'ripple-delete', startFrame: 100, endFrame: 200 };
    expect([unlockedSide(doc, split, NO_LOCKS).command, unlockedSide(doc, split, held('a3')).command, unlockedSide(doc, ripple, held('a1')).command].every(c => c === split || c === ripple)).toBe(true);
    expect(unlockedSide(doc, { type: 'split', clipIds: ['overlay'], frame: 50 }, held('a3')).kept).toEqual([]);
  });
  it('鍵なしは文書を読まずに元の命令・計画を返す。関係のない鍵では束も同じ参照', () => {
    const doc = project(), command: SequenceCommand = { type: 'batch', commands: [{ type: 'split', clipIds: ['a-v'], frame: 300 }] };
    const unread = new Proxy(doc, { get() { throw new Error('鍵なしでは文書を読まない'); } });
    const plan = { command, clearMarks: true, seekTo: 12, afterNotice: '元の知らせ' };
    expect(unlockedSide(unread, command, NO_LOCKS)).toEqual({ command, kept: [] });
    expect(unlockedSide(unread, command, NO_LOCKS).command).toBe(command);
    expect(lockedPlan(unread, plan, NO_LOCKS)).toBe(plan);
    expect(unlockedSide(doc, command, held('a3')).command).toBe(command);
    expect(lockedPlan(doc, plan, held('a3'))).toBe(plan);
  });
  it('linked:false は相手へ広げない。分割点がクリップの端なら残した段に数えない', () => {
    const doc = project(), command: SequenceCommand = { type: 'split', clipIds: ['a-v'], frame: 300, linked: false };
    expect(unlockedSide(doc, command, held('a1')).command).toBe(command);
    expect(unlockedSide(doc, { ...command, clipIds: ['a-a'] }, held('a1'))).toEqual({ command: null, kept: ['A1'] });
    for (const frame of [0, 1200]) {
      const boundary: SequenceCommand = { type: 'split', clipIds: ['a-v', 'a-a'], frame };
      expect(unlockedSide(doc, boundary, held('a1'))).toEqual({ command: boundary, kept: [] });
    }
  });
  it('3本の組: 横移動は未列挙の開いた相手も動かし、縦移動は列挙した映像だけ動かす（U24）', () => {
    const doc = project();
    // 横移動先の30frを空け、別クリップとの重なりで命令が拒否されない入力にする。
    doc.clips = doc.clips.filter(c => c.id !== 'b-v' && c.id !== 'b-a');
    doc.clips.find(c => c.id === 'music')!.linkGroupId = 'link-a';
    doc.tracks.push({ id: 'v3', kind: 'visual', name: 'V3', enabled: true });
    const move: SequenceCommand = { type: 'move', clipIds: ['a-v'], deltaFrames: 30 };
    const horizontal = unlockedSide(doc, move, held('a1'));
    expect(horizontal).toEqual({ command: { ...move, clipIds: ['a-v', 'music'], linked: false }, kept: ['A1'] });
    expect(layout(passes(doc, horizontal.command!, held('a1')), 'a2')).toEqual([[30, 1230, 0]]);
    // マウスは横移動にも元段を付ける。調整時は段指定を除き、音楽を映像段へ移さない。
    const mouse:SequenceCommand={...move,trackId:'v1'},plan={command:mouse};
    expect(unlockedSide(doc,mouse,held('a1'))).toEqual(horizontal);
    expect(layout(passes(doc,unlockedSide(doc,mouse,held('a1')).command!,held('a1')),'a2')).toEqual([[30,1230,0]]);
    for(const locks of [NO_LOCKS,held('a3')]){
      expect(unlockedSide(doc,mouse,locks).command).toBe(mouse);
      expect(lockedPlan(doc,plan,locks)).toBe(plan);
    }
    const vertical = unlockedSide(doc, { ...move, trackId: 'v3' }, held('a1'));
    expect(vertical).toEqual({ command: { ...move, trackId: 'v3', linked: false }, kept: ['A1'] });
    const after = passes(doc, vertical.command!, held('a1'));
    expect([layout(after, 'v3'), layout(after, 'a2')]).toEqual([[[30, 1230, 0]], layout(doc, 'a2')]);
  });
  it('縦だけの移動（deltaFrames:0）はリンクの相手を数えない: ずれた知らせも linked:false も付けず、元の命令そのもの', () => {
    const doc = project(), vertical: SequenceCommand = { type: 'move', clipIds: ['a-v'], deltaFrames: 0, trackId: 'v3' };
    expect(unlockedSide(doc, vertical, held('a1'))).toEqual({ command: vertical, kept: [] });
    expect(unlockedSide(doc, vertical, held('a1')).command).toBe(vertical);
    const plan = { command: vertical };
    expect(lockedPlan(doc, plan, held('a1'))).toBe(plan);
    // 時刻が動く移動は今までどおり相手を数える
    expect(unlockedSide(doc, { ...vertical, deltaFrames: 30 }, held('a1')).kept).toEqual(['A1']);
  });
  it('入れ子の束からロック中のtrimを除き、残った命令の順と参照を保つ。全部がロック中なら束ごとnull', () => {
    const doc = project(), closed: SequenceCommand = { type: 'trim', clipId: 'a-a', edge: 'end', frame: 400, linked: false };
    const open: SequenceCommand = { type: 'delete', clipIds: ['music'], linked: false };
    const mixed: SequenceCommand = { type: 'batch', commands: [{ type: 'batch', commands: [closed] }, open, closed] };
    const out = unlockedSide(doc, mixed, held('a1'));
    expect(out).toEqual({ command: { type: 'batch', commands: [open] }, kept: ['A1'] });
    expect(out.command?.type === 'batch' && out.command.commands[0]).toBe(open);
    expect(layout(passes(doc, out.command!, held('a1')), 'a2')).toEqual([]);
    expect(unlockedSide(doc, { type: 'batch', commands: [closed, { type: 'batch', commands: [closed] }] }, held('a1'))).toEqual({ command: null, kept: ['A1'] });
  });
});
describe('組み替えても止まる時は、共通の検査が全体を止める（D4）', () => {
  it('ロック中の字幕が原音に追従している: 字幕だけロックなら組み替えず（相手はロックしていない）検査で止まる。原音もロックなら映像だけ消して通る', () => {
    const doc = withFollowingTelop(project()), del: SequenceCommand = { type: 'delete', clipIds: ['a-v'] };
    const onlyCaption = unlockedSide(doc, del, held('t1'));
    expect([onlyCaption.command, checkLockedCommands(doc, [onlyCaption.command!], held('t1'))]).toEqual([del, lockedChangeNotice(['字幕'])]);
    expect(checkLockedCommands(doc, [unlockedSide(doc, del, held('t1', 'a1')).command!], held('t1', 'a1'))).toBeNull(); // 字幕の形は受け口の検証を通さない（核だけで見る）
  });
  it('独立速度の挿入クリップ: linked:false が相手（ロック中の原音）のリンク情報も消すので、検査が止める（設計 Codex P1-4）', () => {
    const doc = insertOwnPair(), out = unlockedSide(doc, { type: 'split', clipIds: ['iv'], frame: 7 }, held('a'));
    expect(out.command).toEqual({ type: 'split', clipIds: ['iv'], frame: 7, linked: false });
    expect(checkLockedCommands(doc, [out.command!], held('a'))).toBe(lockedChangeNotice(['原音']));
  });
});
describe('速度の記録を持つ文書（upgradeNativeSpeedMetadata を通した案件）での部分実行（3c 直し・項目 7）', () => {
  /** 主の映像 a-v・b-v を速度の所有者に登録して v2 へ上げた形（核の register-native-speed → upgrade-native-speed）。 */
  const speedProject = () => applySequenceCommand(applySequenceCommand(project(), { type: 'register-native-speed', groupId: 'group', mainClipIds: ['a-v', 'b-v'],
    mainAudioBindings: [{ audioClipId: 'a-a', providerId: 'a-v' }, { audioClipId: 'b-a', providerId: 'b-v' }] } as SequenceCommand), { type: 'upgrade-native-speed' } as SequenceCommand);
  const cases: Array<[string, SequenceCommand, SequenceCommand]> = [
    ['⌘K（分割）', { type: 'split', clipIds: ['a-v'], frame: 300 }, { type: 'split', clipIds: ['a-v'], frame: 300, linked: false }],
    ['削除', { type: 'delete', clipIds: ['a-v'] }, { type: 'delete', clipIds: ['a-v'], linked: false }],
    ['移動', { type: 'move', clipIds: ['b-v'], deltaFrames: 30 }, { type: 'move', clipIds: ['b-v'], deltaFrames: 30, linked: false }],
  ];
  it.each(cases)('%s: 組み替えた命令でも、ロック中の原音の並びは変わらず、1 回の取り消しで戻る。原音の速度の記録が変わるので、共通の検査が止める（観測。止まるので原音は黙って変わらない）', (_name, original, adjusted) => {
    const doc = speedProject(), locks = held('a1');
    expect(doc.speed?.version).toBe(2);
    const out = unlockedSide(doc, original, locks);
    expect(out).toEqual({ command: adjusted, kept: ['A1'] });
    const result = throughServer(doc, out.command!);
    expect(layout(result.after, 'a1')).toEqual(layout(doc, 'a1'));
    expect(result.restoredByOneUndo).toBe(true);
    // 観測: linked:false の分割・削除・移動は、原音の速度の記録（main-audio → independent-audio など）を書き換えるので、検査は止める。
    expect(checkLockedCommands(doc, [out.command!], locks)).toBe(lockedChangeNotice(['A1']));
  });
});
describe('計画の組み替えと知らせ・落とす先', () => {
  it('lockedPlan: 残した段を成功の後の知らせ（afterNotice）にする。何も残らなければ知らせだけ。null・知らせ・鍵なしはそのまま', () => {
    const doc = project(), plan = { command: { type: 'split', clipIds: ['a-v'], frame: 300 } as SequenceCommand, seekTo: 10 };
    expect(lockedPlan(doc, plan, held('a1'))).toEqual({ command: { type: 'split', clipIds: ['a-v'], frame: 300, linked: false }, seekTo: 10, afterNotice: keptSplitNotice(['A1']) });
    expect(lockedPlan(doc, { command: { type: 'delete', clipIds: ['a-v'] } }, held('a1'))).toEqual({ command: { type: 'delete', clipIds: ['a-v'], linked: false }, afterNotice: keptDeleteNotice(['A1']) });
    expect(lockedPlan(doc, { command: { type: 'move', clipIds: ['b-v'], deltaFrames: 3 } }, held('a1'))).toMatchObject({ afterNotice: keptMoveNotice(['A1']) });
    expect(lockedPlan(doc, { command: { type: 'split', clipIds: ['a-a'], frame: 300 } }, held('a1'))).toEqual({ notice: ALL_LOCKED_NOTICE });
    expect([lockedPlan(doc, null, held('a1')), lockedPlan(doc, { notice: 'x' }, held('a1')), lockedPlan(doc, plan, NO_LOCKS)]).toEqual([null, { notice: 'x' }, plan]);
    expect(lockedPlan(doc, plan, NO_LOCKS)).toBe(plan);
    const notice = { notice: 'x' };
    expect(lockedPlan(doc, notice, held('a1'))).toBe(notice);
  });
  it('redirectLockedDrop: 同じ種類で並びが後ろのロックしていない、置く範囲が空いている段（V1 → V2、A1 → A2、A1・A2 → A3）。無ければ undefined、ロックしていなければその段', () => {
    const doc = project(); // 並び v1・a1・a2・v2・a3。a2 は 0〜1200、v2・a3 は 100〜700。1500 からは全部空き
    expect([redirectLockedDrop(doc, 'v1', held('v1'), 1500, 50), redirectLockedDrop(doc, 'a1', held('a1'), 1500, 50), redirectLockedDrop(doc, 'a1', held('a1', 'a2'), 1500, 50), redirectLockedDrop(doc, 'v2', held('v2'), 1500, 50), redirectLockedDrop(doc, 'v2', held('v1'), 300, 50)]).toEqual(['v2', 'a2', 'a3', undefined, 'v2']);
  });
  it('redirectLockedDrop: 置く範囲 [at, at＋尺) が重なる段へは逃がさない。直下に全編の BGM がある時は次の空いた段、全部重なるなら undefined（段選びに任せる）', () => {
    const doc = project();
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 800, 50)).toBe('a3'); // a2（BGM 0〜1200）は重なり、a3（100〜700）は空き
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 300, 50)).toBeUndefined(); // a2・a3 とも重なる
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 650, 100)).toBeUndefined(); // 650〜750 は a3（〜700）とも重なる
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 700, 100)).toBe('a3'); // a3 は 700 で終わるので 700〜800 は空き（端は重ならない）
    expect(redirectLockedDrop(doc, 'v1', held('v1'), 300, 50)).toBeUndefined(); // v2（100〜700）と重なる
    expect(redirectLockedDrop(doc, 'v1', held('v1'), 700, 50)).toBe('v2');
  });
  it('redirectLockedDrop は、実際に置く時の段選び（buildMediaPlacement）と同じ尺で空きを見る。尺の違いで逃がし先が変わり、置いた結果が共通の検査を通る', () => {
    const doc = project(), asset = doc.assets.find(a => a.id === 'clipA')!, locks = held('a1');
    const duration = mediaPlacementDuration(doc, asset, 'audio');
    expect(duration).toBe(1200); // 40 秒 × 30fps（原音の流れから出す）
    expect(redirectLockedDrop(doc, 'a1', locks, 0, duration)).toBeUndefined(); // 0〜1200 は a3（100〜700）とも重なる
    expect(redirectLockedDrop(doc, 'a1', locks, 0, 50)).toBe('a3'); // 0〜50 なら a3 は空き
    const placed = buildMediaPlacement(doc, asset, 800, redirectLockedDrop(doc, 'a1', locks, 800, 50), { role: 'effect', locked: locks, targetKind: 'audio' }, (() => { let n = 0; return () => `n${++n}`; })());
    if ('error' in placed) throw new Error(placed.error);
    const insert = placed.commands.find(c => c.type === 'insert');
    expect(insert?.type === 'insert' && insert.clips.map(c => c.trackId)).toEqual(['a3']);
    expect(passes(doc, { type: 'batch', commands: placed.commands }, locks).clips.length).toBe(doc.clips.length + 1);
  });
  it('部分実行でもclearMarks・seekToを維持し、段名は重複せず通知する。通知の文を固定する', () => {
    const doc = project(), command: SequenceCommand = { type: 'batch', commands: [{ type: 'split', clipIds: ['a-v', 'a-a'], frame: 300 }, { type: 'delete', clipIds: ['overlay', 'overlay-a'] }] };
    const plan = { command, clearMarks: true, seekTo: 40 };
    const before = structuredClone({ doc, plan });
    const next = lockedPlan(doc, plan, held('a1', 'a3'));
    expect(next).toMatchObject({ clearMarks: true, seekTo: 40, afterNotice: 'A1・A3はロック中のため、消さずに残しました。' });
    expect({ doc, plan }).toEqual(before);
    expect(ALL_LOCKED_NOTICE).toBe('ロック中の段のクリップしか当たらないので、何も変えていません。');
    expect(keptSplitNotice(['A1', 'A3'])).toBe('A1・A3はロック中のため、切らずに残しました。');
    expect(keptDeleteNotice(['A1'])).toBe('A1はロック中のため、消さずに残しました。');
    expect(keptMoveNotice(['A1'])).toBe('A1はロック中のため動かしていません。リンクした相手とずれています。');
  });
  it('落とす先は場面フェードを含む段・前の段・置く範囲が空いていない段を除く', () => {
    const doc = project();
    doc.clips.push({ id: 'fade-head', name: '場面', trackId: 'v2', startFrame: 800, durationFrames: 15, clock: { offset: r(0), rate: r(1), duration: r(15) }, content: { kind: 'scene-fade', color: '#000000', phase: 'head' } });
    doc.tracks.push({ id: 'v3', kind: 'visual', name: 'V3', enabled: true });
    expect(redirectLockedDrop(doc, 'v1', held('v1'), 300, 50)).toBe('v3');
    expect(redirectLockedDrop(doc, 'v1', held('v1', 'v3'), 300, 50)).toBeUndefined();
    expect(redirectLockedDrop(doc, 'v3', held('v3'), 300, 50)).toBeUndefined();
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 300, 50)).toBeUndefined(); // 以前は a2（BGM と重なる）を選んでいた
    expect(redirectLockedDrop(doc, 'a1', held('a1'), 1300, 50)).toBe('a2');
  });
});
