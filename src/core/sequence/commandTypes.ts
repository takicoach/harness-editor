import type {SequenceCommand} from './commands';

/**
 * SequenceCommand の判別子を実行時に列挙できる形で 1 箇所に持つ。
 *
 * transport 層（`src/server/sequence/api.ts`）が手書きの文字列配列で受理型を絞ると、
 * union に新コマンドを足したとき reducer のユニットテストは全緑のまま HTTP 経路だけが
 * 400 で死ぬ（T14 の `apply-text-style-all` / `set-text-style-hidden` が実際にそうなった）。
 * 受理集合はこの定数から導出し、ずれは下の型検査とテストで止める。
 */
export const SEQUENCE_COMMAND_TYPES = [
  'apply-silence-cut',
  'adopt-legacy-cut-history',
  'adopt-source-gap',
  'resize-cut-boundary',
  'fill-cut-captions',
  'split-caption',
  'merge-captions',
  'restore-cut',
  'rebase-native-insert-own-keyframe-clock',
  'register-native-insert-own-speed',
  'set-native-insert-own-speed',
  'rebase-native-insert-own-source',
  'upgrade-native-speed-operations',
  'set-native-global-speed',
  'set-native-main-speed',
  'reset-native-main-speed',
  'upgrade-native-speed',
  'register-native-speed',
  'set-scene-fades',
  'batch',
  'set-script',
  'set-ducking',
  'set-transcript',
  'ripple-delete',
  'trim-visible-tail-gap',
  'reorder-ranges',
  'split',
  'create-camera-group',
  'switch-camera-angle',
  'delete',
  'move',
  'trim',
  'unlink',
  'add-track',
  'remove-track',
  'set-main-tracks',
  'set-sequence-format',
  'insert',
  'register-assets',
  'set-material-folder',
  'move-material-to-folder',
  'set-track-enabled',
  'rename-track',
  'set-track-mix',
  'set-media-direction',
  'set-media-ramp',
  'move-track',
  'update-clip',
  'update-clip-attributes',
  'update-archived-clip',
  'swap-usage-content',
  'replace-audio-source',
  'replace-text-style-asset',
  'remove-asset',
  'set-transition',
  'restyle-captions',
  'apply-text-style-all',
  'set-text-style-hidden',
  'add-edit-note',
  'update-edit-note',
  'remove-edit-note',
  'set-edit-note-status',
] as const;

export type SequenceCommandType = (typeof SEQUENCE_COMMAND_TYPES)[number];

/** `/command` 以外の専用ルートだけが発行する編集操作（transport の明示的な拒否リスト）。 */
export const SEQUENCE_COMMAND_TYPES_NOT_OVER_HTTP = [
  'apply-silence-cut',
  // 旧カットの引き継ぎ。/legacy-cuts/adopt が planId/planDigest の同一性を検証してから発行する。
  'adopt-legacy-cut-history',
  // 文字起こしの取り込み。/transcribe/apply が素材の指紋一致を検証してから発行する。
  'set-transcript',
  // 台本の構成変更。/script/edit-review の下見を通した結果からサーバーが組み立てる。
  'reorder-ranges',
  // 退避クリップの書き換え。画面から単独で使う経路は無く、swap-usage-content の中の部品としてだけ使う。
  'update-archived-clip',
  // メインの記録。/main/append と取り込みの確定がサーバで組み立てる batch の部品としてだけ使う。
  'set-main-tracks',
  // 書式の決定。未初期化の案件に最初の動画を足す batch の先頭としてだけ使う（Undo 1回で配置ごと戻る）。
  'set-sequence-format',
] as const satisfies readonly SequenceCommandType[];

/**
 * 1 リクエストで実行できる編集操作（batch の葉）の上限。
 * transport（api.ts）が数え、UI（まとめドラッグ）も同じ値で先に断る。
 */
export const MAX_SEQUENCE_COMMAND_LEAVES = 50;

/**
 * swap-usage-content（使用箇所をまとめて書き換える。葉としては1件）が1回で書き換える片の上限（live と退避の合計）。
 * 試し差し替えは、これを超える使用箇所を試しの前に断る（trialSwap.ts）。
 */
export const MAX_USAGE_SWAP_TARGETS = 5000;
export const MAX_CLIP_ATTRIBUTE_TARGETS = 500;

/** 履歴操作は SequenceCommand ではないが EditRequest の一部として /command が受ける。 */
export const SEQUENCE_HISTORY_COMMAND_TYPES = ['undo', 'redo'] as const;

type AssertNever<T extends never> = T;
/** 定数に union へ無い綴りが混ざったら tsc が落ちる。 */
export type NoExtraSequenceCommandType = AssertNever<Exclude<SequenceCommandType, SequenceCommand['type']>>;
/** union へメンバーを足して定数へ足し忘れたら tsc が落ちる。 */
export type NoMissingSequenceCommandType = AssertNever<Exclude<SequenceCommand['type'], SequenceCommandType>>;


// Existing documents identify this library lane by name.
export const MOTION_TRACK_NAME = '素材置場（モーション）';
export const MOTION_TRACK_RENAME_REASON = '素材置場のモーションを自動配置するトラックなので、名前は変えられません。';
export const RESERVED_TRACK_NAME_REASON = 'この名前は素材置場のモーションを自動配置するトラック用に予約されています。';
export const MAX_TRACK_NAME_LENGTH = 256;
export function normalizeTrackName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name=value.trim().normalize('NFC');
  return name && name.length<=MAX_TRACK_NAME_LENGTH && !/[\x00-\x1f\x7f]/.test(name) ? name : null;
}
