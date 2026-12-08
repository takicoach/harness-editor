/**
 * 設定の全画面（O1）の目録。左の一覧の小見出し・節と、各行の名前・説明をここに 1 か所で持つ。
 * 画面（NativeSettingsPage）・検索（filterSettings）・⌘K の検索窓（設定の項目）が同じ目録を読む。
 * 行の id は画面の data-settings-row に出し、⌘K から行へ飛ぶ時の目印にもする。
 */
import type { IconName } from '../../Icon';

export type SettingsGroupId = 'general' | 'edit' | 'other';
export type SettingsSectionId = 'display' | 'sound' | 'ai' | 'timeline' | 'playback' | 'shortcuts' | 'library' | 'plugins' | 'help';

export interface SettingsGroupDef { id: SettingsGroupId; title: string }
export interface SettingsSectionDef { id: SettingsSectionId; group: SettingsGroupId; title: string; icon: IconName; desc: string }
export interface SettingsRowDef { id: string; section: SettingsSectionId; label: string; desc?: string; /** 名前・説明に無いが、探す時に使う言葉。 */ keywords?: readonly string[] }

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'general', title: '一般' },
  { id: 'edit', title: '編集' },
  { id: 'other', title: 'そのほか' },
];

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  { id: 'display', group: 'general', title: '表示', icon: 'monitor', desc: '明るさ・詰め具合・動きの量・背景の透過・FPS メーター。' },
  { id: 'sound', group: 'general', title: '知らせと音', icon: 'bell', desc: '操作した時の音。' },
  { id: 'ai', group: 'general', title: 'AI', icon: 'sparkles', desc: '声での入力。' },
  { id: 'timeline', group: 'edit', title: 'タイムライン', icon: 'film', desc: '右パネルとタイムラインの並び、スナップ、編集タブ。' },
  { id: 'playback', group: 'edit', title: '再生', icon: 'play', desc: '早送りの速さと、プレビューの補助線。' },
  { id: 'shortcuts', group: 'edit', title: 'ショートカット', icon: 'keyboard', desc: 'キーの一覧と割り当ての変更。' },
  { id: 'library', group: 'other', title: '素材置場', icon: 'archive', desc: 'どの案件からでも使える素材の保存先。' },
  { id: 'plugins', group: 'other', title: 'プラグイン', icon: 'adjust', desc: '入れたプラグインの版の確認・外す・前の版に戻す。' },
  { id: 'help', group: 'other', title: 'ヘルプ', icon: 'help', desc: '使い方と、はじめの案内。' },
];

export const SETTINGS_ROWS: readonly SettingsRowDef[] = [
  { id: 'theme', section: 'display', label: 'テーマ', desc: 'システムに合わせる・ライト・ダーク。', keywords: ['明るさ', 'ダークモード'] },
  { id: 'density', section: 'display', label: '密度', desc: 'コンパクトにすると行や余白が詰まります。' },
  { id: 'reduce-motion', section: 'display', label: 'アニメーションを減らす', desc: '画面の動きを止めます。' },
  { id: 'window-glass', section: 'display', label: '背景を透かす', desc: '編集画面の外枠とタイムラインの地を少し透かし、窓の後ろをすりガラスのように見せます（Mac だけ）。', keywords: ['透過', '透明', 'すりガラス', 'vibrancy'] },
  { id: 'fps-meter', section: 'display', label: 'FPS メーターを出す', desc: '編集画面の右下に、直近 1 秒の動きのなめらかさ（1 秒あたりのコマ数と、時間のかかったコマの長さ）を出します。', keywords: ['fps', 'フレーム', 'コマ', 'なめらか', '重い', 'カクつき'] },
  { id: 'sound-enabled', section: 'sound', label: '操作音', desc: '編集の操作をした時に小さな音を鳴らします。' },
  { id: 'sound-kind', section: 'sound', label: '音の種類', desc: '控えめ・標準。' },
  { id: 'voice-note', section: 'ai', label: '声で入力', desc: '話した文をこの Mac の中で文字にして、AI の入力欄に入れます。', keywords: ['音声'] },
  { id: 'research', section: 'ai', label: '調べ物の提供元', desc: 'サムネの調べ物に使う外のサービスの接続。', keywords: ['サムネ', '外のサービス'] },
  { id: 'dock-layout', section: 'timeline', label: '右パネル', desc: 'ふつう・縦長。仕上げと編集タブで選べます。' },
  { id: 'timeline-layout', section: 'timeline', label: 'タイムライン', desc: 'ふつう・全幅。' },
  { id: 'snap', section: 'timeline', label: 'スナップを最初から ON', desc: 'クリップを動かす時に、端や再生位置へ吸い付きます。' },
  { id: 'pro-mode', section: 'timeline', label: '編集タブを出す', desc: 'トラックに並べて切る、トラック型 の並びとキーの画面です。切ると隠れます。', keywords: ['Track', 'トラック', 'プロモード'] },
  { id: 'pro-pure', section: 'timeline', label: 'Harness の追加表示を出さない', desc: '「カットした部分」の行を隠し、トラック名は段を広げた時だけ出します。' },
  { id: 'edit-buttons', section: 'timeline', label: 'ボタンの並び', desc: 'モニターの下に出すボタンの並びと表示。' },
  { id: 'shuttle-max', section: 'playback', label: 'J / L 連打の最高速度', desc: '4× か 8×。' },
  { id: 'safe-area', section: 'playback', label: 'セーフエリアを表示', desc: 'プレビューに文字の安全な範囲の線を出します。' },
  { id: 'shortcut-list', section: 'shortcuts', label: '一覧を見る', desc: 'すべてのキーの一覧を開きます。' },
  { id: 'keymap', section: 'shortcuts', label: 'キーを変える', desc: '操作ごとのキーの割り当てを変えます。' },
  { id: 'library-location', section: 'library', label: '素材置場の場所', desc: '保存先のフォルダの中にあります。保存先を変えると一緒に移ります。', keywords: ['フォルダ'] },
  { id: 'plugin-list', section: 'plugins', label: '入れたプラグイン', desc: '版の確認・外す・前の版に戻す・ファイルを選んで追加。' },
  { id: 'help', section: 'help', label: '編集の手順を調べる', desc: '使い方（ヘルプ）を開きます。' },
  { id: 'onboarding', section: 'help', label: 'はじめの案内', desc: 'AI・明るさ・保存先・素材置場・最初の案件の 5 段を、もう一度出します。' },
];

/** 探す時の表記ゆれをそろえる（全角・半角、大文字・小文字、前後の空白）。 */
export function normalizeQuery(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface SettingsFilter {
  rows: ReadonlySet<string>;
  sections: ReadonlySet<SettingsSectionId>;
}

/**
 * 検索で節と行を絞る。行の名前・説明・言葉、または節の名前に、空白で区切った語がすべて含まれる行を残す
 * （節の名前に当たった時はその節の行をすべて残す）。空の検索は available の全部。
 * available: 今の画面で描いている行（プロモードの時だけの行などを除いた物）。渡さなければ目録の全部。
 */
export function filterSettings(query: string, available?: ReadonlySet<string>, rows: readonly SettingsRowDef[] = SETTINGS_ROWS,
  sections: readonly SettingsSectionDef[] = SETTINGS_SECTIONS): SettingsFilter {
  const words = normalizeQuery(query).split(' ').filter(Boolean);
  const titles = new Map(sections.map(section => [section.id, normalizeQuery(section.title)]));
  const hitRows = new Set<string>(), hitSections = new Set<SettingsSectionId>();
  for (const row of rows) {
    if (available && !available.has(row.id)) continue;
    const text = normalizeQuery([row.label, row.desc ?? '', ...(row.keywords ?? [])].join(' '));
    const sectionTitle = titles.get(row.section) ?? '';
    if (words.every(word => text.includes(word) || sectionTitle.includes(word))) { hitRows.add(row.id); hitSections.add(row.section); }
  }
  return { rows: hitRows, sections: hitSections };
}

export function settingsRow(id: string): SettingsRowDef | undefined { return SETTINGS_ROWS.find(row => row.id === id); }
export function settingsSection(id: string): SettingsSectionDef | undefined { return SETTINGS_SECTIONS.find(section => section.id === id); }
