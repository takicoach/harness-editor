/**
 * 速度を登録した案件の字幕は、表示を字幕の記録（template）から作り直す。クリップの欄のうち、編集の組（editGroupId）・ラベル色・有効の切は
 * 記録へ移らず、作り直した表示と合わずに断られていた（2026-11-29、編集タブの「グループ化」で見つかった）。
 * 画面と同じ update-clip の batch で付けた値が、速度を変えても保存し直しても残ることを見る。
 */
import { describe, expect, it } from 'vitest';
import { applySequenceCommand, type SequenceCommand } from './commands';
import { fixture } from './fixtures';
import type { SequenceDocument } from './model';
import { parseSequence, serializeSequence } from './validate';
import { rational as r } from './time';

const apply = (document: SequenceDocument, command: SequenceCommand) => applySequenceCommand(document, command);
function withSpeed(document: SequenceDocument, rate = 2): SequenceDocument {
  const main = document.clips.filter(clip => clip.trackId === 'v1' && clip.content.kind === 'video');
  const registered = document.speed ? document : apply(document, { type: 'register-native-speed', groupId: 'speed', mainClipIds: main.map(clip => clip.id),
    mainAudioBindings: document.clips.filter(clip => clip.trackId === 'a1' && clip.content.kind === 'audio').map(clip => ({ audioClipId: clip.id, providerId: main.find(video => video.startFrame === clip.startFrame)!.id })) } as SequenceCommand);
  return apply(registered, { type: 'set-native-global-speed', rate: r(rate) } as SequenceCommand);
}
const telopOf = (document: SequenceDocument) => document.clips.find(clip => clip.content.kind === 'telop')!;
const patches = [
  ['編集の組', { editGroupId: 'edit-group' }, (document: SequenceDocument) => telopOf(document).editGroupId, 'edit-group'],
  ['ラベル色', { labelColor: 'violet' }, (document: SequenceDocument) => telopOf(document).labelColor, 'violet'],
  ['有効の切', { enabled: false }, (document: SequenceDocument) => telopOf(document).enabled, false],
] as const;

describe('速度を登録した案件の字幕のクリップの欄', () => {
  it.each(patches)('登録の後に %s を付けられ、速度を変えても保存し直しても残る', (_label, patch, read, expected) => {
    const speedy = withSpeed(fixture());
    // 編集タブの「グループ化」・ラベル色・有効の切と同じ命令（NativeWorkspace の updateEditGroup ほか）。
    const edited = apply(speedy, { type: 'batch', commands: [{ type: 'update-clip', clipId: telopOf(speedy).id, patch }] } as SequenceCommand);
    expect(read(edited)).toBe(expected);
    const faster = withSpeed(edited, 3);
    expect(read(faster), '速度を変えて表示を作り直しても残る').toBe(expected);
    expect(read(parseSequence(serializeSequence(faster))), '保存し直しても残る').toBe(expected);
  });

  it.each(patches)('%s を付けた字幕のある案件にも速度を登録でき、残る', (_label, patch, read, expected) => {
    const before = apply(fixture(), { type: 'update-clip', clipId: 'telop', patch } as SequenceCommand);
    const speedy = withSpeed(before);
    expect(read(speedy)).toBe(expected);
    expect(read(parseSequence(serializeSequence(speedy)))).toBe(expected);
  });

  it('付けた欄を外すと記録からも消える（作り直しで戻ってこない）', () => {
    const speedy = withSpeed(fixture()), id = telopOf(speedy).id;
    const grouped = apply(speedy, { type: 'update-clip', clipId: id, patch: { editGroupId: 'edit-group', labelColor: 'violet' } } as SequenceCommand);
    const cleared = apply(grouped, { type: 'update-clip', clipId: id, patch: { editGroupId: null, labelColor: null } } as SequenceCommand);
    const faster = withSpeed(cleared, 3);
    expect([telopOf(faster).editGroupId, telopOf(faster).labelColor]).toEqual([undefined, undefined]);
  });

  it('有効の切を有効に戻すと、速度を変えても切に戻らない', () => {
    const speedy = withSpeed(fixture()), id = telopOf(speedy).id;
    const off = apply(speedy, { type: 'update-clip', clipId: id, patch: { enabled: false } } as SequenceCommand);
    const on = apply(off, { type: 'update-clip', clipId: id, patch: { enabled: true } } as SequenceCommand);
    expect(telopOf(on).enabled).toBeUndefined();
    expect(telopOf(withSpeed(on, 3)).enabled).toBeUndefined();
  });

  // 速度の案件の字幕は本編（所有者）に付いて分かれる（字幕だけの分割は元から断る）。本編だけ・本編と字幕を一緒に、の 2 通りで分割する。
  const mainOf = (document: SequenceDocument) => document.clips.find(clip => clip.trackId === 'v1' && clip.content.kind === 'video')!;
  const splitWays = [['本編と字幕を一緒に', true], ['本編だけ', false]] as const;
  const groupWithMusic = (document: SequenceDocument) => apply(document, { type: 'batch', commands: [telopOf(document).id, 'music'].map(clipId => ({ type: 'update-clip', clipId, patch: { editGroupId: 'edit-group' } })) } as SequenceCommand);
  const splitAtTelop = (document: SequenceDocument, withTelop: boolean) => {
    const telop = telopOf(document);
    const next = apply(document, { type: 'split', clipIds: withTelop ? [mainOf(document).id, telop.id] : [mainOf(document).id], frame: telop.startFrame + Math.floor(telop.durationFrames / 2) });
    return next.clips.filter(clip => clip.content.kind === 'telop').map(clip => clip.editGroupId);
  };

  it.each(splitWays)('組の相手がいる字幕を%s分割すると、片は組に残る', (_label, withTelop) => {
    const pieces = splitAtTelop(groupWithMusic(withSpeed(fixture())), withTelop);
    expect(pieces).toHaveLength(2);
    expect(pieces).toEqual(['edit-group', 'edit-group']);
  });

  it.each(splitWays)('組の相手を消して 1 本だけ組の ID が残った字幕を%s分割すると、片同士は組にならない', (_label, withTelop) => {
    const lone = (document: SequenceDocument) => {
      const next = apply(groupWithMusic(document), { type: 'delete', clipIds: ['music'] });
      expect(telopOf(next).editGroupId, '相手を消しても字幕の ID は残る（前提）').toBe('edit-group');
      return next;
    };
    // 速度の無い案件（対照）: 分かれた 2 片はどちらの分け方でも ID を外す（commands.ts の分割）。
    expect(splitAtTelop(lone(fixture()), withTelop), '速度の無い案件').toEqual([undefined, undefined]);
    const pieces = splitAtTelop(lone(withSpeed(fixture())), withTelop);
    expect(pieces).toHaveLength(2);
    expect(pieces, '2 片が同じ ID で組にならない').toEqual([undefined, undefined]);
  });

  it.each([
    ['ラベル色', 'labelColor', 'bogus'],
    ['編集の組', 'editGroupId', '../bad id'],
    ['有効', 'enabled', 'no'],
  ] as const)('不正な%sを入れた記録は、読み込みで断られる', (_label, key, value) => {
    const speedy = withSpeed(fixture()), id = telopOf(speedy).id;
    const json = JSON.parse(serializeSequence(speedy)) as { clips: Array<Record<string, unknown> & { id: string; speed?: { captions?: Array<{ template: Record<string, unknown> }> } }> };
    let templates = 0;
    for (const clip of json.clips) {
      if (clip.id === id) clip[key] = value;
      for (const ledger of clip.speed?.captions ?? []) { ledger.template[key] = value; templates++; }
    }
    expect(templates, '字幕の記録がある（存在検査）').toBeGreaterThan(0);
    expect(() => parseSequence(JSON.stringify(json))).toThrow();
  });
});
