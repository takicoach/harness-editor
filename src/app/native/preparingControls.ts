import type { EditButtonArea } from '../layout/editButtonLayout';

// 準備中の操作を個別に表示する場合は、該当する項目だけを true にする。
// 並び替えの定義と保存済み設定はこの表示設定と独立して持つ。
const PREPARING_CONTROLS = {
  'program:find-similar': false,
  'program:compare': false,
  'program:proxy': false,
  'program:mute': false,
  'source:find-similar': false,
  'source:marker': false,
  'source:proxy': false,
  'source-options:magnification': false,
  'source-options:marker-settings': false,
  'source-options:playback-resolution': false,
  'source-options:monitor-settings': false,
  'tools:rearrange-music': false,
  'tools:pen': false,
  'tools:polygon': false,
  'tools:select-object-region': false,
  'tools:pen-mask': false,
  'tools:vertical-text': false,
  'tools:create-media-with-ai': false,
  'tools:extend-with-ai': false,
  'sequence:close-tab': false,
  'sequence:tab-menu': false,
  'sequence:select-tab': false,
  'sequence:insert-sequence': false,
  'track:patch': false,
  'track:sync': false,
  'track:record': false,
};

export type PreparingControl = keyof typeof PREPARING_CONTROLS;
export type PreparingControlId<Area extends EditButtonArea> =
  Extract<PreparingControl, `${Area}:${string}`> extends `${Area}:${infer Id}` ? Id : never;

export function showPreparingControl(control: PreparingControl): boolean {
  return PREPARING_CONTROLS[control];
}

export function showEditButton(area: EditButtonArea, id: string): boolean {
  return PREPARING_CONTROLS[`${area}:${id}` as PreparingControl] !== false;
}
