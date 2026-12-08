/** 左から・上からの既定の順。モニターごとに同名でも役割が違うボタンは別列に持つ。 */
export const EDIT_BUTTONS = {
  program: [
    ['find-similar', '似た場面を探す'],
    ['marker', 'マーカーを追加'],
    ['mark-in', '開始点を設定'],
    ['mark-out', '終了点を設定'],
    ['go-in', '開始点へ移動'],
    ['frame-back', '1フレーム戻る'],
    ['play', '再生 / 停止'],
    ['frame-forward', '1フレーム進む'],
    ['go-out', '終了点へ移動'],
    ['lift', '範囲を取り除き隙間を残す'],
    ['extract', '範囲を取り除き後ろを詰める'],
    ['export-frame', 'フレームを書き出す'],
    ['compare', '映像を並べて比べる'],
    ['proxy', '軽い映像に切り替える'],
    ['mute', 'プログラムをミュート'],
    ['edit-buttons', 'ボタンの並びを設定'],
  ],
  source: [
    ['find-similar', '似た場面を探す'],
    ['marker', 'マーカーを追加'],
    ['mark-in', '開始点を設定'],
    ['mark-out', '終了点を設定'],
    ['go-in', '開始点へ移動'],
    ['frame-back', '1フレーム戻る'],
    ['play', '再生 / 停止'],
    ['frame-forward', '1フレーム進む'],
    ['go-out', '終了点へ移動'],
    ['insert', 'インサート'],
    ['overwrite', '上書き'],
    ['export-frame', 'フレームを書き出す'],
    ['proxy', '軽い映像に切り替える'],
    ['mute', '素材プレビューをミュート'],
    ['edit-buttons', 'ボタンの並びを設定'],
  ],
  tools: [
    ['select', '選択'],
    ['track-select', '後ろのクリップをまとめて選ぶ'],
    ['track-select-back', '前のクリップをまとめて選ぶ'],
    ['ripple', '詰めて調整'],
    ['roll', 'つなぎ目を動かす'],
    ['fit-duration-by-speed', '速度を変えて長さを合わせる'],
    ['rearrange-music', '曲を長さに合わせて組み替える'],
    ['razor', '分割'],
    ['slip', 'スリップ'],
    ['slide', 'スライド'],
    ['pen', 'ペン'],
    ['shape', '四角'],
    ['ellipse', '楕円'],
    ['shape-arrow', '矢印'],
    ['shape-line', '直線'],
    ['shape-triangle', '三角'],
    ['shape-angle', '分度器'],
    ['text', 'テロップ'],
    ['title', 'タイトル'],
    ['polygon', '多角形'],
    ['select-object-region', '被写体の範囲を切り抜く'],
    ['ellipse-mask', '楕円で切り抜く'],
    ['rect-mask', '長方形で切り抜く'],
    ['pen-mask', '線で囲んで切り抜く'],
    ['hand', '手のひら'],
    ['zoom', 'ズーム'],
    ['vertical-text', '縦書き文字'],
    ['create-media-with-ai', 'AIで素材を作る'],
    ['extend-with-ai', 'AIで素材を延ばす'],
    ['range', 'なぞってカット'],
  ],
} as const;

export type EditButtonArea = keyof typeof EDIT_BUTTONS;
export interface EditButtonSetting { id: string; visible: boolean }
export type EditButtonSettings = Readonly<Record<EditButtonArea, readonly EditButtonSetting[]>>;

export const EDIT_BUTTON_AREAS: readonly EditButtonArea[] = ['program', 'source', 'tools'];

export const TOOL_SLOTS = [
  {id:'selection', label:'選択', tools:['select']},
  {id:'track', label:'トラック選択', tools:['track-select','track-select-back']},
  {id:'edge', label:'端の編集', tools:['ripple','roll','fit-duration-by-speed']},
  {id:'split', label:'分割', tools:['razor','range']},
  {id:'slip-slide', label:'スリップ／スライド', tools:['slip','slide']},
  {id:'shape', label:'図形', tools:['shape','ellipse','shape-arrow','shape-line','shape-triangle','shape-angle']},
  {id:'text', label:'文字', tools:['text','title']},
  {id:'mask', label:'切り抜き', tools:['ellipse-mask','rect-mask']},
  {id:'navigation', label:'手のひら／ズーム', tools:['hand','zoom']},
] as const;
export type ToolSlot = typeof TOOL_SLOTS[number];

/** 旧いボタン列を最初に現れる同類の順に束ねる。ID と表示設定は書き換えない。 */
export function toolSlots(settings: readonly EditButtonSetting[]) {
  const slots = new Map<ToolSlot, EditButtonSetting[]>();
  for (const setting of settings) {
    const slot = TOOL_SLOTS.find(candidate => candidate.tools.some(id => id === setting.id));
    if (!slot) continue;
    const members = slots.get(slot);
    if (members) members.push(setting);
    else slots.set(slot, [setting]);
  }
  return [...slots].map(([slot, members]) => ({slot, members}));
}

export function defaultEditButtons(area: EditButtonArea): EditButtonSetting[] {
  const buttons = EDIT_BUTTONS[area].map(([id]) => ({ id, visible: true }));
  if (area !== 'tools') return buttons;
  const grouped: EditButtonSetting[] = TOOL_SLOTS.flatMap(slot => slot.tools.map(id => ({id, visible:true})));
  return [...grouped, ...buttons.filter(button => !grouped.some(item => item.id === button.id))];
}

// 以前の版が保存した工具 ID を読み続けるための別名。
const oldToolIds = new Map([
  ['rate-stretch','fit-duration-by-speed'],
  ['remix','rearrange-music'],
  ['mask','select-object-region'],
  ['generative-media','create-media-with-ai'],
  ['generative-extend','extend-with-ai'],
]);

function resolvedId(id: string, area: EditButtonArea): string {
  return area === 'tools' ? oldToolIds.get(id) ?? id : id;
}

export function preferenceRecord(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
}

function parseArea(raw: unknown, area: EditButtonArea): EditButtonSetting[] {
  const defaults = defaultEditButtons(area);
  const known = new Set(defaults.map(item => item.id));
  const seen = new Set<string>();
  const result: EditButtonSetting[] = [];
  if (Array.isArray(raw)) {
    for (const value of raw) {
      const row = preferenceRecord(value);
      if (!row || typeof row.id !== 'string') continue;
      const id = resolvedId(row.id, area);
      if (!known.has(id) || seen.has(id)) continue;
      seen.add(id);
      if (typeof row.visible === 'boolean') result.push({id, visible:row.visible});
    }
  }
  const saved = new Set(result.map(({id}) => id));
  defaults.forEach((item, index) => {
    if (saved.has(item.id)) return;
    if (area === 'tools') {
      const slot = TOOL_SLOTS.find(candidate => candidate.tools.some(id => id === item.id));
      const sibling = slot ? result.map(row => slot.tools.some(id => id === row.id)).lastIndexOf(true) : -1;
      if (sibling >= 0) {
        result.splice(sibling + 1, 0, item);
        return;
      }
    }
    result.splice(index, 0, item);
  });
  return result;
}

export function parseEditButtons(raw: unknown): EditButtonSettings {
  const settings = preferenceRecord(raw);
  return {
    program: parseArea(settings?.program, 'program'),
    source: parseArea(settings?.source, 'source'),
    tools: parseArea(settings?.tools, 'tools'),
  };
}

export function blockedEditButtonAreas(raw: unknown): EditButtonArea[] {
  if (raw === undefined) return [];
  const record = preferenceRecord(raw);
  if (!record) return [...EDIT_BUTTON_AREAS];
  return EDIT_BUTTON_AREAS.filter(area => record[area] !== undefined && !Array.isArray(record[area]));
}

/** Replace the known slots while preserving keys and rows another version may read. */
export function mergeEditButtons(raw: unknown, changes: Partial<EditButtonSettings>, resetIncompatible = false): unknown {
  const record = preferenceRecord(raw);
  if (!resetIncompatible && raw !== undefined && !record) return raw;
  const blocked = blockedEditButtonAreas(raw);
  const merged = {...record};
  for (const area of EDIT_BUTTON_AREAS) {
    const items = changes[area];
    if (items === undefined || (!resetIncompatible && blocked.includes(area))) continue;
    const old = record?.[area];
    const known = parseArea(items, area);
    const ids = new Set(known.map(item => item.id));
    const previous = new Map<string, Record<string, unknown>>();
    const slots = (Array.isArray(old) ? old : []).map((value: unknown) => {
      const row = preferenceRecord(value);
      if (!row || typeof row.id !== 'string') return {raw:value};
      const id = resolvedId(row.id, area);
      if (!ids.has(id)) return {raw:value};
      if (previous.has(id)) return {duplicate:true};
      previous.set(id, row);
      return {known:true};
    });
    const updated = known.map(item => ({...item, ...previous.get(item.id), visible:item.visible}));
    let index = 0;
    merged[area] = [...slots.flatMap(slot => slot.known ? [updated[index++]] : slot.duplicate ? [] : [slot.raw]),
      ...updated.slice(index)];
  }
  return merged;
}
