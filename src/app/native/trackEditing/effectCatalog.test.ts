import {describe, expect, it} from 'vitest';
import {EFFECT_ENTRIES, effectTree, filterEffects, normalizeQuery} from './effectCatalog';
import {TELOP_ANIMATION_IDS} from '../../../core/telopAnimation';

describe('effectCatalog', () => {
  it('id が重ならず、4 つの大分類に並ぶ', () => {
    expect(new Set(EFFECT_ENTRIES.map(e => e.id)).size).toBe(EFFECT_ENTRIES.length);
    expect(effectTree(EFFECT_ENTRIES).map(c => c.name)).toEqual(['映像の効果', '切り替え', '文字の動き', '音の効果']);
  });
  it('製品にある文字の動きを全部（なし以外）並べる', () => {
    expect(EFFECT_ENTRIES.filter(e => e.action.kind === 'text-animation')).toHaveLength(TELOP_ANIMATION_IDS.length - 1);
  });
  it('切り替えは重ねる 9 種＋単色 2 種', () => {
    expect(EFFECT_ENTRIES.filter(e => e.action.kind === 'transition')).toHaveLength(11);
  });
  it('空の検索は全部、かな・カタカナ・英字・全角で引ける', () => {
    expect(filterEffects('')).toHaveLength(EFFECT_ENTRIES.length);
    expect(filterEffects('  ')).toHaveLength(EFFECT_ENTRIES.length);
    expect(filterEffects('ぼかし').map(e => e.id)).toContain('blur');
    expect(filterEffects('ボカシ').map(e => e.id)).toContain('blur');
    expect(filterEffects('BLUR').map(e => e.id)).toContain('blur');
    expect(filterEffects('ｂｌｕｒ').map(e => e.id)).toContain('blur');
    expect(filterEffects('ずーむ').map(e => e.id)).toEqual(expect.arrayContaining(['motion-zoomIn', 'enter-zoom']));
    expect(filterEffects('zoom in').map(e => e.id)).toContain('motion-zoomIn');
  });
  it('一致が無ければ空', () => { expect(filterEffects('zzzz存在しない')).toEqual([]); });
  it('大分類名でも絞れる', () => { expect(filterEffects('切り替え').every(e => e.path[0] === '切り替え')).toBe(true); });
  it('normalizeQuery はカタカナを平仮名へ', () => { expect(normalizeQuery(' ズーム ')).toBe('ずーむ'); });
});
