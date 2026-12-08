import {TELOP_ANIMATION_IDS, TELOP_ANIMATION_LABELS, type TelopAnimationId} from '../../../core/telopAnimation';

/**
 * 追加の編集配置「エフェクト」パネルの一覧。製品に今ある効果・切り替え・文字の動き・音のフェードだけを並べる（新しい効果は作らない）。
 * 分類・名前は自前の日本語。適用は既存の編集命令（update-clip / set-transition / set-scene-fades）へ落とす（effectApply.ts）。
 */
export type ColorField = 'brightness' | 'contrast' | 'saturation' | 'temperature';
export type MotionPresetId = 'zoomIn' | 'zoomOut' | 'panLeft' | 'panRight' | 'fadeIn';
export type InOutKind = 'fade' | 'zoom' | 'pop' | 'slideIn';
export type TransitionChoice = 'crossfade' | 'slideLeft' | 'slideRight' | 'slideUp' | 'slideDown'
  | 'wipeLeft' | 'wipeRight' | 'wipeUp' | 'wipeDown' | 'fadeBlack' | 'fadeWhite';

export type EffectAction =
  | {kind: 'color'; field: ColorField}
  | {kind: 'blur'}
  | {kind: 'flip-x'}
  | {kind: 'motion'; preset: MotionPresetId}
  | {kind: 'enter' | 'exit'; anim: InOutKind}
  | {kind: 'transition'; choice: TransitionChoice}
  | {kind: 'text-animation'; id: TelopAnimationId}
  | {kind: 'audio-fade'; edge: 'in' | 'out'};

export interface EffectEntry {
  id: string;
  /** [大分類, 小分類]。木の 2 段。 */
  path: readonly [string, string];
  label: string;
  /** 行の下に出す 1 行の説明。 */
  hint: string;
  /** 検索用の読み・英字（かな・英字で引けるように）。 */
  keywords: string;
  action: EffectAction;
}

export const CATEGORY_VIDEO = '映像の効果';
export const CATEGORY_TRANSITION = '切り替え';
export const CATEGORY_TEXT = '文字の動き';
export const CATEGORY_AUDIO = '音の効果';

/** 色の調整で付ける量。細かい値は右の「調整」で変える。 */
export const COLOR_STEP = 20;
/** ぼかしの強さ（px。0〜40 が有効）。 */
export const BLUR_AMOUNT = 8;
/** 登場・退場の長さ。 */
export const IN_OUT_FRAMES = 8;
/** 切り替えの長さ。 */
export const TRANSITION_FRAMES = 15;

const color = (field: ColorField, label: string, keywords: string): EffectEntry => ({
  id: `color-${field}`, path: [CATEGORY_VIDEO, '色の調整'], label, keywords,
  hint: `${COLOR_STEP} 上げて付けます。細かい値は「調整」で。`, action: {kind: 'color', field},
});
const motion = (preset: MotionPresetId, label: string, keywords: string): EffectEntry => ({
  id: `motion-${preset}`, path: [CATEGORY_VIDEO, '動き'], label, keywords,
  hint: '表示のあいだ、ゆっくり動かします。', action: {kind: 'motion', preset},
});
const inOutNames: Record<InOutKind, [string, string]> = {fade: ['フェード', 'fade ふぇーど'], zoom: ['ズーム', 'zoom ずーむ'], pop: ['ポップ', 'pop ぽっぷ'], slideIn: ['スライド', 'slide すらいど']};
const inOut = (kind: 'enter' | 'exit', anim: InOutKind): EffectEntry => ({
  id: `${kind}-${anim}`, path: [CATEGORY_VIDEO, '登場と退場'], label: `${kind === 'enter' ? '登場' : '退場'}：${inOutNames[anim][0]}`,
  keywords: `${kind === 'enter' ? 'とうじょう enter in' : 'たいじょう exit out'} ${inOutNames[anim][1]}`,
  hint: `${IN_OUT_FRAMES} フレームで${kind === 'enter' ? '現れ' : '消え'}ます。`, action: {kind, anim},
});
const transition = (choice: TransitionChoice, label: string, keywords: string, hint: string): EffectEntry => ({
  id: `transition-${choice}`, path: [CATEGORY_TRANSITION, choice.startsWith('fade') ? '単色' : '重ねる'], label, keywords, hint, action: {kind: 'transition', choice},
});

const TRANSITION_ENTRIES: EffectEntry[] = [
  transition('crossfade', 'クロスフェード', 'crossfade くろすふぇーど dissolve', '前の映像から次の映像へ溶け合わせます。'),
  ...([['Left', '左へ', 'ひだり left'], ['Right', '右へ', 'みぎ right'], ['Up', '上へ', 'うえ up'], ['Down', '下へ', 'した down']] as const).flatMap(([dir, name, kw]) => [
    transition(`slide${dir}` as TransitionChoice, `スライド（${name}）`, `slide すらいど ${kw}`, '次の映像が押し出すように入ります。'),
    transition(`wipe${dir}` as TransitionChoice, `ワイプ（${name}）`, `wipe わいぷ ${kw}`, '境目が動いて次の映像に切り替わります。'),
  ]),
  transition('fadeBlack', 'フェード（暗転）', 'fade black ふぇーど あんてん くろ', '黒へ落としてから次の映像へ。'),
  transition('fadeWhite', 'フェード（白転）', 'fade white ふぇーど はくてん しろ', '白へ飛ばしてから次の映像へ。'),
];

const TEXT_KEYWORDS: Partial<Record<TelopAnimationId, string>> = {
  fadeOnly: 'fade ふぇーど', slideIn: 'slide すらいど', charByChar: 'char もじごと', popIn: 'pop ぽっぷ', wipeReveal: 'wipe わいぷ',
  typeCursor: 'type typing たいぷ', underlineGrow: 'underline あんだーらいん', jumpPop: 'jump じゃんぷ', stampPress: 'stamp すたんぷ', blurOutFocus: 'blur ぼかし',
};
const TEXT_ENTRIES: EffectEntry[] = TELOP_ANIMATION_IDS.filter(id => id !== 'none').map(id => ({
  id: `text-${id}`, path: [CATEGORY_TEXT, '登場の動き'] as const, label: TELOP_ANIMATION_LABELS[id].name,
  keywords: `${TEXT_KEYWORDS[id] ?? ''} ${TELOP_ANIMATION_LABELS[id].description}`, hint: TELOP_ANIMATION_LABELS[id].description,
  action: {kind: 'text-animation' as const, id},
}));

export const EFFECT_ENTRIES: readonly EffectEntry[] = [
  color('brightness', '明るさ', 'brightness あかるさ'),
  color('contrast', 'コントラスト', 'contrast こんとらすと'),
  color('saturation', '彩度', 'saturation さいど いろのこさ'),
  color('temperature', '色温度', 'temperature おんど いろあい あたたかい'),
  {id: 'blur', path: [CATEGORY_VIDEO, '見た目'], label: 'ぼかし', keywords: 'blur ぼかし', hint: `画像をぼかします（強さ ${BLUR_AMOUNT}）。`, action: {kind: 'blur'}},
  {id: 'flip-x', path: [CATEGORY_VIDEO, '見た目'], label: '左右反転', keywords: 'flip mirror さゆうはんてん はんてん', hint: '画像を左右に裏返します。', action: {kind: 'flip-x'}},
  motion('zoomIn', 'ズームイン', 'zoom in ずーむいん'),
  motion('zoomOut', 'ズームアウト', 'zoom out ずーむあうと'),
  motion('panLeft', '左へ移動', 'pan left ひだり いどう'),
  motion('panRight', '右へ移動', 'pan right みぎ いどう'),
  motion('fadeIn', 'フェードイン', 'fade in ふぇーどいん'),
  ...(['fade', 'zoom', 'pop', 'slideIn'] as const).flatMap(anim => [inOut('enter', anim), inOut('exit', anim)]),
  ...TRANSITION_ENTRIES,
  ...TEXT_ENTRIES,
  {id: 'audio-fade-in', path: [CATEGORY_AUDIO, 'フェード'], label: '音のフェードイン', keywords: 'fade in ふぇーどいん おと', hint: '音を 1 秒かけて立ち上げます。', action: {kind: 'audio-fade', edge: 'in'}},
  {id: 'audio-fade-out', path: [CATEGORY_AUDIO, 'フェード'], label: '音のフェードアウト', keywords: 'fade out ふぇーどあうと おと', hint: '音を 1 秒かけて消します。', action: {kind: 'audio-fade', edge: 'out'}},
];

/** 全角・大文字小文字・カタカナの違いを吸収する（かな・英字どちらでも引ける）。 */
const EFFECT_DRAG_PREFIX = 'application/x-harness-effect-';
export function effectDragType(id:string):string{return EFFECT_DRAG_PREFIX+id.toLowerCase();}
export function draggedEffect(types:readonly string[]):EffectEntry|undefined{
  const type=types.find(value=>value.startsWith(EFFECT_DRAG_PREFIX));
  return type===undefined?undefined:EFFECT_ENTRIES.find(entry=>effectDragType(entry.id)===type);
}

export function normalizeQuery(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60)).replace(/\s+/g, ' ').trim();
}
const haystack = (entry: EffectEntry) => normalizeQuery(`${entry.label} ${entry.keywords} ${entry.path.join(' ')}`);

/** 空なら全部。空白で区切った語を全部含む項目だけ（名前・読み・分類名を見る）。 */
export function filterEffects(query: string, entries: readonly EffectEntry[] = EFFECT_ENTRIES): EffectEntry[] {
  const words = normalizeQuery(query).split(' ').filter(Boolean);
  if (!words.length) return [...entries];
  return entries.filter(entry => { const text = haystack(entry); return words.every(word => text.includes(word)); });
}

export interface EffectBranch { name: string; entries: EffectEntry[] }
export interface EffectCategory { name: string; branches: EffectBranch[]; count: number }
/** 大分類 → 小分類 → 項目の木（出てくる順を保つ）。 */
export function effectTree(entries: readonly EffectEntry[]): EffectCategory[] {
  const out: EffectCategory[] = [];
  for (const entry of entries) {
    let category = out.find(item => item.name === entry.path[0]);
    if (!category) { category = {name: entry.path[0], branches: [], count: 0}; out.push(category); }
    let branch = category.branches.find(item => item.name === entry.path[1]);
    if (!branch) { branch = {name: entry.path[1], entries: []}; category.branches.push(branch); }
    branch.entries.push(entry); category.count++;
  }
  return out;
}
