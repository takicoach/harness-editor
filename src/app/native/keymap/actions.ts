// src/app/native/keymap/actions.ts
import type { WorkspaceMode } from '../../layout/layoutPreset';
import type { NativeTool } from '../NativeTimeline';

export const TRACK_CONTEXT_ACTIONS={
  'rename-clip':'クリップ名を変更',
  'remove-clip-attributes':'クリップ属性を削除する',
  'replace-clip-from-material':'選択中の素材でクリップを置き換える',
  'replace-clip-from-source-in':'素材プレビューの開始点で置き換える',
  'unlink-clips':'映像と音声の連動を解除',
  'compound-clip':'まとめクリップにする',
  'unwrap-compound-clip':'まとめを解除する',
  'clip-speed-ramp':'途中の速度を変更',
  'reverse-clip':'順再生・逆再生を切り替える',
  'hold-current-frame':'再生位置のコマで静止する',
  'hold-clip-in':'クリップの開始点で静止する',
  'hold-clip-out':'クリップの終了点で静止する',
  'split-and-hold':'再生位置で分けて後ろを静止する',
  'release-held-frame':'静止を解除する',
  'clip-label-menu':'クリップのラベル色を選ぶ',
  'add-adjustment-layer':'再生位置に調整レイヤーを置く',
  'create-camera-angles':'アングルの組を作る',
  'create-reframed-copy':'縦・正方形に作り替え',
  'export-current-frame':'再生位置のコマを書き出す',
  'add-video-track':'映像トラックを足す',
  'add-audio-track':'音声トラックを足す',
  'remove-empty-track':'空のトラックを削除',
  'track-lock-toggle':'トラックのロックを切り替える',
  'track-mix-dialog':'トラックの音量とパンを調整',
  'audio-track-mute-toggle':'音声トラックのミュートを切り替える',
  'clip-gain-up':'クリップのゲインを 1 dB 上げる',
  'clip-gain-down':'クリップのゲインを 1 dB 下げる',
  'remove-selected-material':'選択中の素材を案件から外す',
} as const;
export type TrackContextAction=keyof typeof TRACK_CONTEXT_ACTIONS;
export const isTrackContextAction=(id:string):id is TrackContextAction=>Object.hasOwn(TRACK_CONTEXT_ACTIONS,id);

/** 追加の編集配置の編集タブだけで使う操作。Harness 配置・確認・仕上げタブの照合と一覧には出ない（resolveKeymap の style）。 */
export const TRACK_ACTION_IDS = [
  'import-project-media', 'open-program-timecode', 'open-text-add', 'mark-in', 'mark-out', 'mark-clip', 'clear-in', 'clear-out', 'clear-in-out', 'go-in', 'go-out', 'go-prev-edit', 'go-next-edit',
  'lift', 'extract', 'add-edit', 'add-edit-all', 'clear-selection', 'ripple-delete-selection',
  'trim-prev-to-playhead', 'trim-next-to-playhead', 'tool-ripple', 'tool-roll', 'tool-fit-duration-by-speed', 'tool-track-select', 'tool-track-select-back', 'tool-slip', 'tool-slide', 'tool-hand', 'tool-zoom', 'tool-rect-mask', 'tool-ellipse-mask', 'zoom-fit', 'zoom-in', 'zoom-out',
  'toggle-audio-targets', 'toggle-video-targets',
  'add-marker', 'go-next-marker', 'go-prev-marker',
  'nudge-left', 'nudge-right', 'nudge-left-five', 'nudge-right-five',
  'move-clip-up', 'move-clip-down',
  'track-heights-expand', 'track-heights-compact',
  'select-all-clips', 'deselect-clips', 'select-at-playhead',
  'copy-clips', 'cut-clips', 'paste-clips', 'insert-paste-clips', 'duplicate-clips',
  'paste-clip-attributes', 'group-clips', 'ungroup-clips',
  'focus-effects', 'focus-track-mixer',
  'focus-materials', 'focus-source-monitor', 'focus-timeline', 'focus-program-monitor',
  'queue-video-export',
  'create-material-folder', 'remove-marker-at-playhead',
  'camera-angle-1', 'camera-angle-2', 'camera-angle-3', 'camera-angle-4',
  ...(Object.keys(TRACK_CONTEXT_ACTIONS) as TrackContextAction[]),
  'source-insert', 'source-overwrite', 'clip-speed-dialog', 'toggle-clip-enabled', 'clip-gain-dialog',
] as const;
export type TrackActionId = (typeof TRACK_ACTION_IDS)[number];

export type ActionId = TrackActionId
  | 'play-toggle' | 'shuttle-reverse' | 'shuttle-stop' | 'shuttle-forward' | 'shuttle-slow-reverse' | 'shuttle-slow-forward'
  | 'frame-back' | 'frame-forward' | 'frame-back-5' | 'frame-forward-5' | 'frame-back-10' | 'frame-forward-10' | 'go-start' | 'go-end'
  | 'tool-select' | 'tool-razor' | 'tool-range' | 'snap-toggle' | 'ripple-toggle'
  | 'edit-note' | 'split' | 'delete' | 'escape' | 'undo' | 'redo' | 'save' | 'help';
export type ActionGroup = '再生' | '編集' | '工具' | '表示';
/** キーを解決する配置。編集タブはトラック（track）、確認・仕上げタブは Harness（D8）。編集タブの見た目の選択（EditStyle）とは別。 */
export type KeyLayout = 'harness' | 'track';
export interface ActionDef { id: ActionId; label: string; group: ActionGroup; modes: readonly WorkspaceMode[]; fixed?: boolean; tool?: NativeTool; /** この配置だけで有効（省略 = どちらの配置でも）。 */ styles?: readonly KeyLayout[] }

const ALL: readonly WorkspaceMode[] = ['review', 'edit', 'finish'];
const EDIT: readonly WorkspaceMode[] = ['edit'];
const TRACK: readonly KeyLayout[] = ['track'];
/** 確認・仕上げタブだけ（編集タブのトラック配置には出さない）。 */
const HARNESS: readonly KeyLayout[] = ['harness'];

/** 操作の正本。キーは持たない（presets.ts と利用者の上書きが持つ）。 */
export const ACTIONS: readonly ActionDef[] = [
  { id: 'play-toggle', label: '再生 / 停止', group: '再生', modes: ALL },
  { id: 'shuttle-reverse', label: '逆再生（連打で 2・4・8 倍）', group: '再生', modes: ALL },
  { id: 'shuttle-stop', label: '停止（押したまま逆再生 / 順再生のキーで 1 コマ送り）', group: '再生', modes: ALL },
  { id: 'shuttle-forward', label: '順再生（連打で 2・4・8 倍）', group: '再生', modes: ALL },
  { id: 'shuttle-slow-reverse', label: 'スロー逆再生', group: '再生', modes: ALL },
  { id: 'shuttle-slow-forward', label: 'スロー順再生', group: '再生', modes: ALL },
  { id: 'frame-back', label: '1 コマ戻る', group: '再生', modes: ALL },
  { id: 'frame-forward', label: '1 コマ進む', group: '再生', modes: ALL },
  { id: 'frame-back-5', label: '5 コマ戻る', group: '再生', modes: ALL },
  { id: 'frame-forward-5', label: '5 コマ進む', group: '再生', modes: ALL },
  { id: 'frame-back-10', label: '10 コマ戻る', group: '再生', modes: ALL },
  { id: 'frame-forward-10', label: '10 コマ進む', group: '再生', modes: ALL },
  { id: 'go-start', label: '先頭へ', group: '再生', modes: ALL },
  { id: 'go-end', label: '末尾へ', group: '再生', modes: ALL },
  { id: 'go-prev-edit', label: '前のつなぎ目へ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'go-next-edit', label: '次のつなぎ目へ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'go-in', label: 'イン点へ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'go-out', label: 'アウト点へ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'tool-select', label: '選択', group: '工具', modes: ALL, tool: 'select' },
  { id: 'tool-razor', label: '分割', group: '工具', modes: ALL, tool: 'razor' },
  { id: 'open-text-add', label: 'テロップの追加メニューを開く', group: '工具', modes: EDIT, styles: TRACK },
  { id: 'tool-range', label: 'なぞってカット', group: '工具', modes: ALL, tool: 'range' },
  { id: 'snap-toggle', label: 'スナップ', group: '工具', modes: ALL },
  // 追加の編集配置の編集タブでは詰めるかどうかを工具で決める。記憶（rippleOn）は全タブ共通なので、そこで切り替えられると他のタブの詰め方が黙って変わる
  { id: 'ripple-toggle', label: '詰める（端を短くした範囲を全トラックから取り除く）', group: '工具', modes: ALL, styles: HARNESS },
  { id: 'tool-ripple', label: '詰めて調整', group: '工具', modes: EDIT, styles: TRACK, tool: 'ripple' },
  { id: 'tool-roll', label: 'つなぎ目を動かす', group: '工具', modes: EDIT, styles: TRACK, tool: 'roll' },
  { id: 'tool-track-select', label: '後ろのクリップをまとめて選ぶ', group: '工具', modes: EDIT, styles: TRACK, tool: 'track-select' },
  { id: 'tool-track-select-back', label: '前のクリップをまとめて選ぶ', group: '工具', modes: EDIT, styles: TRACK, tool: 'track-select-back' },
  { id: 'tool-slip', label: 'スリップ', group: '工具', modes: EDIT, styles: TRACK, tool: 'slip' },
  { id:'tool-rect-mask', label:'長方形で切り抜く', group:'工具', modes:EDIT, styles:TRACK, tool:'rect-mask' },
  { id:'tool-ellipse-mask', label:'楕円で切り抜く', group:'工具', modes:EDIT, styles:TRACK, tool:'ellipse-mask' },
  { id: 'tool-fit-duration-by-speed', label: '速度を変えて長さを合わせる', group: '工具', modes: EDIT, styles: TRACK, tool: 'fit-duration-by-speed' },
  { id: 'tool-slide', label: 'スライド', group: '工具', modes: EDIT, styles: TRACK, tool: 'slide' },
  { id: 'tool-hand', label: '手のひら', group: '工具', modes: EDIT, styles: TRACK, tool: 'hand' },
  { id: 'tool-zoom', label: 'ズーム工具', group: '工具', modes: EDIT, styles: TRACK, tool: 'zoom' },
  { id: 'edit-note', label: '仕上げ: いま止めた位置に指示を書く', group: '編集', modes: ['finish'] },
  { id: 'split', label: '再生位置で分割', group: '編集', modes: ALL },
  { id: 'delete', label: '選択範囲をカット / クリップを削除', group: '編集', modes: ALL },
  { id: 'mark-in', label: 'イン点を打つ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'mark-out', label: 'アウト点を打つ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'mark-clip', label: 'クリップの範囲をインとアウトに設定', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clear-in', label: 'イン点を消す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clear-out', label: 'アウト点を消す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clear-in-out', label: 'イン点とアウト点を消す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'lift', label: 'イン〜アウトを消して隙間を残す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'extract', label: 'イン〜アウトを消して詰める', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'add-edit', label: '再生位置で切る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'add-edit-all', label: '再生位置で全トラックを切る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clear-selection', label: '消去（クリップは隙間を残す・隙間は詰める）', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'ripple-delete-selection', label: '消して詰める', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'trim-prev-to-playhead', label: '前のつなぎ目から再生位置までを詰める', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'trim-next-to-playhead', label: '再生位置から次のつなぎ目までを詰める', group: '編集', modes: EDIT, styles: TRACK },
  // 番号の箱（対象トラック）を種類ごとにまとめて切り替える。文書は変えない。
  { id: 'toggle-audio-targets', label: '音声の段を全部対象にする / 外す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'toggle-video-targets', label: '映像の段を全部対象にする / 外す', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'add-marker', label: '再生位置にマーカーを打つ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'open-program-timecode', label: '再生位置の時刻を入力', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'go-next-marker', label: '次のマーカーへ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'go-prev-marker', label: '前のマーカーへ', group: '再生', modes: EDIT, styles: TRACK },
  { id: 'nudge-left', label: 'クリップを1コマ左へ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'nudge-right', label: 'クリップを1コマ右へ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'nudge-left-five', label: 'クリップを5コマ左へ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'nudge-right-five', label: 'クリップを5コマ右へ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'move-clip-up', label: 'クリップを上のトラックへ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'move-clip-down', label: 'クリップを下のトラックへ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'select-at-playhead', label: '再生位置のクリップを選ぶ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'select-all-clips', label: '全クリップを選ぶ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'deselect-clips', label: 'タイムラインの選択を解除', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'copy-clips', label: 'クリップをコピー', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'cut-clips', label: 'クリップを切り取る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'paste-clips', label: '再生位置にクリップを貼る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'insert-paste-clips', label: '再生位置に挿入して貼る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'duplicate-clips', label: 'クリップの直後に複製', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'source-insert', label: '素材の選択範囲を挿入', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'source-overwrite', label: '素材の選択範囲で上書き', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'toggle-clip-enabled', label: 'クリップの有効状態を切り替える', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clip-gain-dialog', label: 'クリップのゲイン', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'clip-speed-dialog', label: 'クリップの速度と長さ', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'paste-clip-attributes', label: '属性を選んで貼り付ける', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'group-clips', label: 'グループにする', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'ungroup-clips', label: 'グループを解除する', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'camera-angle-1', label: 'アングル 1 に切り替える', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'camera-angle-2', label: 'アングル 2 に切り替える', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'camera-angle-3', label: 'アングル 3 に切り替える', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'camera-angle-4', label: 'アングル 4 に切り替える', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'queue-video-export', label: '動画の書き出しをキューに追加', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'import-project-media', label: '素材を読み込む', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'create-material-folder', label: '素材のフォルダを作る', group: '編集', modes: EDIT, styles: TRACK },
  { id: 'remove-marker-at-playhead', label: '再生位置のマーカーを削除', group: '編集', modes: EDIT, styles: TRACK },
  ...(Object.entries(TRACK_CONTEXT_ACTIONS) as [TrackContextAction,string][]).map(([id,label])=>({
    id,label,group:'編集' as const,modes:EDIT,styles:TRACK,
  })),
  { id: 'escape', label: '選択を解除', group: '編集', modes: ALL, fixed: true },
  { id: 'undo', label: '元に戻す', group: '編集', modes: ALL },
  { id: 'redo', label: 'やり直す', group: '編集', modes: ALL },
  { id: 'save', label: '保存', group: '編集', modes: ALL },
  { id: 'help', label: 'ショートカット一覧', group: '表示', modes: ALL },
  { id: 'zoom-fit', label: '全体を表示', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'zoom-in', label: '拡大', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'zoom-out', label: '縮小', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'track-heights-expand', label: 'すべてのトラックを広げる', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'track-heights-compact', label: 'すべてのトラックを狭める', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-materials', label: '素材一覧にフォーカス', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-source-monitor', label: '素材プレビューにフォーカス', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-timeline', label: 'タイムラインにフォーカス', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-program-monitor', label: 'プログラムモニターにフォーカス', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-effects', label: 'エフェクトパネルを選ぶ', group: '表示', modes: EDIT, styles: TRACK },
  { id: 'focus-track-mixer', label: 'トラックミキサーを選ぶ', group: '表示', modes: EDIT, styles: TRACK },
];

export function actionDef(id: ActionId): ActionDef { const def = ACTIONS.find(a => a.id === id); if (!def) throw new Error(`unknown action ${id}`); return def; }
export const FRAME_STEPS: Partial<Record<ActionId, number>> = { 'frame-back': -1, 'frame-forward': 1, 'frame-back-5': -5, 'frame-forward-5': 5, 'frame-back-10': -10, 'frame-forward-10': 10 };
export const SHUTTLE_ACTIONS: Partial<Record<ActionId, { kind: 'reverse' | 'stop' | 'forward'; slow: boolean }>> = {
  'shuttle-reverse': { kind: 'reverse', slow: false }, 'shuttle-stop': { kind: 'stop', slow: false }, 'shuttle-forward': { kind: 'forward', slow: false },
  'shuttle-slow-reverse': { kind: 'reverse', slow: true }, 'shuttle-slow-forward': { kind: 'forward', slow: true },
};
export const TOOL_ACTIONS: Record<NativeTool, ActionId> = { select: 'tool-select', razor: 'tool-razor', range: 'tool-range', ripple: 'tool-ripple', roll: 'tool-roll', 'fit-duration-by-speed': 'tool-fit-duration-by-speed', 'rect-mask':'tool-rect-mask', 'ellipse-mask':'tool-ellipse-mask',
  'track-select':'tool-track-select', 'track-select-back':'tool-track-select-back', slip:'tool-slip', slide:'tool-slide', hand:'tool-hand', zoom:'tool-zoom',
};
