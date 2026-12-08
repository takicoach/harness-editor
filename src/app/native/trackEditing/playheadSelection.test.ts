import {describe, expect, it} from 'vitest';
import {labDocument, withV2} from './__fixtures__/lab';
import {playheadSelection} from './editPoints';
import {NO_TARGET_OVERRIDES} from './trackTargets';

const main = new Set(['v1','a1']);
const all = new Set([...main,'v2']);
const unlocked = new Set<string>();

describe('再生位置の選択', () => {
  it('対象の最上段の映像を選び、映像のない場所は音声を選ぶ', () => {
    const doc = withV2(labDocument());
    expect(playheadSelection(doc, 100, all, NO_TARGET_OVERRIDES, unlocked, true)).toEqual(['overlay']);
    expect(playheadSelection(doc, 1200, main, NO_TARGET_OVERRIDES, unlocked, false)).toEqual(['b-v']);
    expect(playheadSelection(doc, 1200, new Set(['a1']), NO_TARGET_OVERRIDES, unlocked, false)).toEqual(['b-a']);
    expect(playheadSelection(doc, 2400, all, NO_TARGET_OVERRIDES, unlocked, true)).toEqual([]);
  });

  it('無効なクリップとロック中の段を飛ばし、リンク選択が有効なときだけ相手を含める', () => {
    const doc = withV2(labDocument());
    doc.clips.find(clip=>clip.id==='overlay')!.enabled = false;
    expect(playheadSelection(doc, 100, all, NO_TARGET_OVERRIDES, unlocked, false)).toEqual(['a-v']);
    expect(playheadSelection(doc, 100, all, NO_TARGET_OVERRIDES, unlocked, true)).toEqual(['a-v','a-a']);
    expect(playheadSelection(doc, 100, all, NO_TARGET_OVERRIDES, new Set(['a1']), true)).toEqual(['a-v']);
    expect(playheadSelection(doc, 100, new Set(['v2']), NO_TARGET_OVERRIDES, unlocked, true)).toEqual([]);
  });
});
