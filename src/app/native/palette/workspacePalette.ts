/**
 * 作業画面の検索窓（O13）の結果を作る。操作はショートカットの表から（実行は同じキーを送る）、素材は今の案件の素材。
 * - 操作はキーを押して離した形で送る（押しただけだと、停止（K）の「押したまま」の状態が残り、次の J・L が 1 コマ送りになる）。
 * - サムネの作業画面では動画の操作のキーは読まれない（NativeThumbnailWorkspace が自前のキーで受ける）ので、操作と素材は出さない。
 * - 素材は素材一覧に行のある物だけ（部品の素材は一覧に出ない）。選ぶと素材一覧でその行を表示する（revealAsset）。
 */
import type { SequenceAsset } from '../../../core/sequence/model';
import type { Chord } from '../keymap/keys';
import type { ResolvedKeymap } from '../keymap/resolve';
import { shortcutRows } from '../keymap/rows';
import { chordKeyboardInit, settingsPaletteItems, type PaletteItem } from './paletteModel';

export interface WorkspacePaletteInput {
  keymap: ResolvedKeymap;
  thumbnailOpen: boolean;
  assets: readonly SequenceAsset[];
  /** 素材のタブを切り替え、絞り込みを外し、フォルダを開いてその行を表示する。 */
  revealAsset(assetId: string): void;
  openSettingsRow(row: string): void;
}

/** 割り当てのキーを 1 回押して離す（本物のキー入力と同じく keydown の後に keyup）。 */
export function pressChord(chord: Chord, target: EventTarget = document.body): void {
  const init = chordKeyboardInit(chord);
  target.dispatchEvent(new KeyboardEvent('keydown', init));
  target.dispatchEvent(new KeyboardEvent('keyup', init));
}

export function workspacePaletteItems({ keymap, thumbnailOpen, assets, revealAsset, openSettingsRow }: WorkspacePaletteInput): PaletteItem[] {
  const settings = settingsPaletteItems(openSettingsRow);
  if (thumbnailOpen) return settings;
  return [
    ...shortcutRows(keymap).map(row => ({ id: row.id, group: 'actions' as const, label: row.label, hint: row.group, keys: row.chords[0]?.[0],
      run: () => { const chord = keymap.byAction.get(row.id)?.[0]; if (chord) pressChord(chord); } })),
    ...settings,
    ...assets.filter(asset => asset.kind !== 'component').map(asset => ({ id: asset.id, group: 'assets' as const, label: asset.name, hint: 'この案件の素材',
      icon: 'film' as const, run: () => revealAsset(asset.id) })),
  ];
}
