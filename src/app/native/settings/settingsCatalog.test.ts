import { describe, expect, it } from 'vitest';
import { filterSettings, normalizeQuery, SETTINGS_GROUPS, SETTINGS_ROWS, SETTINGS_SECTIONS } from './settingsCatalog';

describe('settingsCatalog', () => {
  it('一般・編集・そのほかの 3 つの小見出しに、仕様の順で 9 つの節が並ぶ', () => {
    expect(SETTINGS_GROUPS.map(group => group.title)).toEqual(['一般', '編集', 'そのほか']);
    expect(SETTINGS_SECTIONS.map(section => `${section.group}:${section.title}`)).toEqual([
      'general:表示', 'general:知らせと音', 'general:AI', 'edit:タイムライン', 'edit:再生', 'edit:ショートカット',
      'other:素材置場', 'other:プラグイン', 'other:ヘルプ',
    ]);
  });

  it('行の id は重ならず、どの行も目録の節に属する', () => {
    const ids = SETTINGS_ROWS.map(row => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sections = new Set(SETTINGS_SECTIONS.map(section => section.id));
    expect(SETTINGS_ROWS.every(row => sections.has(row.section))).toBe(true);
  });

  it('空の検索はすべての行と節を残す', () => {
    const result = filterSettings('  ');
    expect(result.rows.size).toBe(SETTINGS_ROWS.length);
    expect(result.sections.size).toBe(SETTINGS_SECTIONS.length);
  });

  it('名前の部分一致で行と節を絞る', () => {
    const result = filterSettings('スナップ');
    expect([...result.rows]).toEqual(['snap']);
    expect([...result.sections]).toEqual(['timeline']);
  });

  it('説明と言葉にも当たる（ダークモード → テーマ）。AI の印の項目は無い', () => {
    expect([...filterSettings('ロゴ').rows]).toEqual([]);
    expect([...filterSettings('ダークモード').rows]).toEqual(['theme']);
  });

  it('節の名前に当たった時は、その節の行をすべて残す', () => {
    const result = filterSettings('再生');
    expect(result.rows.has('shuttle-max')).toBe(true);
    expect(result.rows.has('safe-area')).toBe(true);
  });

  it('空白で区切った語はすべてを含む行だけ残す', () => {
    expect([...filterSettings('セーフ 線').rows]).toEqual(['safe-area']);
    expect(filterSettings('セーフ ロゴ').rows.size).toBe(0);
  });

  it('全角・半角と大文字・小文字をそろえて探す', () => {
    expect(normalizeQuery('  ＡＩ　の印 ')).toBe('ai の印');
    expect([...filterSettings('ｊ / ｌ').rows]).toEqual(['shuttle-max']);
  });

  it('今の画面で描いていない行は、当たっても残さない', () => {
    const available = new Set(SETTINGS_ROWS.map(row => row.id).filter(id => id !== 'pro-pure'));
    expect(filterSettings('追加表示', available).rows.size).toBe(0);
    expect(filterSettings('追加表示').rows.has('pro-pure')).toBe(true);
  });
});
