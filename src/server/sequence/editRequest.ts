import {isCameraAngleNumber,MAX_CAMERA_ANGLES} from '../../core/sequence/cameraAngles';
import {isAudioTrackMix} from '../../core/sequence/audioTrackMix';
import {MAX_MATERIAL_FOLDER_NAME,isSequenceLabelColor,normalizeMaterialFolderName} from '../../core/sequence/model';
import {HttpError} from '../http';
import {validatePreserveTrackIds} from '../../core/sequence/rippleScope';
import {validateRestoreCutCommand} from '../../core/sequence/cutArchive';
import {validateResizeCutBoundaryCommand} from '../../core/sequence/cutBoundary';
import {validateAdoptSourceGap} from '../../core/sequence/adoptSourceGap';
import {isNativeSpeedCommandType,nativeSpeedRate,validateNativeSpeedCommand} from '../../core/sequence/speedCommandValidation';
import {validateSceneFadeEdit} from '../../core/sequence/sceneFadeEdits';
import {MAX_CLIP_ATTRIBUTE_TARGETS,MAX_SEQUENCE_COMMAND_LEAVES,MAX_USAGE_SWAP_TARGETS,MOTION_TRACK_NAME,normalizeTrackName,RESERVED_TRACK_NAME_REASON,SEQUENCE_COMMAND_TYPES,SEQUENCE_COMMAND_TYPES_NOT_OVER_HTTP,SEQUENCE_HISTORY_COMMAND_TYPES} from '../../core/sequence/commandTypes';
import type {EditRequest} from '../../core/sequence/session';
import {EDIT_NOTE_COMMAND_TYPES,isEditNoteMarkerDetails} from '../../core/sequence/editNotes';
import {approvedCaptionStyleSchema} from '../../shared/referenceStyle';

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '要求の形式が不正です');
  return value as Record<string, unknown>;
}
export function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) throw new HttpError(400, '要求のIDが不正です');
  return value;
}
export function integer(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new HttpError(400, '要求の番号が不正です');
  return value as number;
}
/**
 * /command が受け付ける操作は SequenceCommand の union から導出する（手書きの列挙をやめる）。
 * 専用ルートだけが発行するものは SEQUENCE_COMMAND_TYPES_NOT_OVER_HTTP に理由つきで並べ、
 * 「union − 拒否リスト ＋ 履歴操作 = 受理集合」をテストで固定する（commandAllowList.test.ts）。
 */
export const SEQUENCE_API_COMMAND_TYPES: readonly string[] = [
  ...SEQUENCE_COMMAND_TYPES.filter(type => !(SEQUENCE_COMMAND_TYPES_NOT_OVER_HTTP as readonly string[]).includes(type)),
  ...SEQUENCE_HISTORY_COMMAND_TYPES,
];
const EDIT_NOTE_HTTP_KEYS: Record<string, readonly string[]> = {
  'add-edit-note': ['type', 'text', 'frame', 'at', 'marker'],
  'update-edit-note': ['type', 'noteId', 'text', 'at', 'marker'],
  'remove-edit-note': ['type', 'noteId'],
  'set-edit-note-status': ['type', 'noteId', 'status'],
};
/** 画面（/command）から受ける指示の命令。依頼中・AI 対応済みへの変更は依頼の口と harness-editor video apply だけが作る（設計: 依頼の固定）。 */
function assertHttpEditNoteCommand(command: Record<string, unknown>): void {
  const allowed = EDIT_NOTE_HTTP_KEYS[String(command.type)]!;
  if (Object.keys(command).some(key => !allowed.includes(key))) throw new HttpError(400, '編集指示の操作に未対応の項目があります');
  if (command.noteId !== undefined) id(command.noteId);
  if (command.marker !== undefined && command.marker !== null && !isEditNoteMarkerDetails(command.marker)) throw new HttpError(400, 'マーカーの設定が不正です');
  if (command.type === 'set-edit-note-status' && command.status !== 'open' && command.status !== 'confirmed')
    throw new HttpError(400, '画面から変えられるのは「済」と「未対応に戻す」だけです');
}
export function editRequest(body: Record<string, unknown>, options: { libraryPlacement?: boolean } = {}, depth = 0, budget = {leafCount: 0, attributeTargets: 0}): EditRequest {
  const command = object(body.command), type = command.type;
  if (typeof type!=='string'||!SEQUENCE_API_COMMAND_TYPES.includes(type)) throw new HttpError(400, '未対応の編集操作です');
  // Count editing leaves across the entire HTTP request. Batch containers,
  // including empty batches, do not consume the existing 50-operation budget.
  if (type !== 'batch' && ++budget.leafCount > MAX_SEQUENCE_COMMAND_LEAVES) throw new HttpError(400, 'まとめる編集操作が多すぎます');
  if ('preserveTrackIds' in command) {
    if (type !== 'ripple-delete' && !(type === 'trim' && command.ripple === true))
      throw new HttpError(400, 'この操作には時間編集しない段を指定できません');
    try { validatePreserveTrackIds(command.preserveTrackIds); }
    catch (error) { throw new HttpError(400, '時間編集しない段の指定が不正です', {cause:error}); }
  }
  if(isNativeSpeedCommandType(type))validateNativeSpeedCommand(command);
  if(type==='set-scene-fades')validateSceneFadeEdit(command.targets,command.change);
  // 転換の形だけをここで見る。つなぎ目との一致・重なりの妥当性は set-transition と
  // 文書検証が持つ（UI は planTransition の結果をそのまま渡す）。
  if(type==='set-transition'){
    if(typeof command.joinKey!=='string'||!command.joinKey||command.joinKey.length>512)throw new HttpError(400,'つなぎ目の指定が不正です');
    if(command.transition!==null){
      const transition=object(command.transition);
      // SequenceTransition（id を除く）が持ちうるキーだけを許す。未知キーはここで弾く。
      const allowed=['trackId','outClipId','inClipId','kind','startFrame','durationFrames','edge','audioCurve','joinKey','joinFrame'];
      if(Object.keys(transition).some(key=>!allowed.includes(key)))throw new HttpError(400,'転換の内容が不正です');
      for(const key of ['trackId','outClipId','inClipId','kind'])if(typeof transition[key]!=='string'||!transition[key])throw new HttpError(400,'転換の内容が不正です');
      integer(transition.startFrame);integer(transition.durationFrames);
      if((transition.durationFrames as number)<1)throw new HttpError(400,'転換の長さが不正です');
      if(transition.edge!==undefined&&transition.edge!=='in'&&transition.edge!=='out')throw new HttpError(400,'転換の内容が不正です');
      if(transition.audioCurve!==undefined&&transition.audioCurve!=='linear'&&transition.audioCurve!=='none')throw new HttpError(400,'転換の内容が不正です');
      if(transition.joinKey!==undefined&&(typeof transition.joinKey!=='string'||!transition.joinKey))throw new HttpError(400,'転換の内容が不正です');
      if(transition.joinFrame!==undefined)integer(transition.joinFrame);
    }
  }
  if (type === 'remove-asset') id(command.assetId);
  if ((EDIT_NOTE_COMMAND_TYPES as readonly string[]).includes(type)) assertHttpEditNoteCommand(command);
  // 文字スタイルの一括適用・表示切替。番号の実在はカタログを持つ document 側が見る。
  if (type === 'apply-text-style-all') {
    if (command.trackId !== undefined) id(command.trackId);
    id(command.assetId); integer(command.styleId); if ((command.styleId as number) < 1) throw new HttpError(400, 'スタイル番号が不正です');
    if (command.clearUnsupportedAnimations !== undefined && typeof command.clearUnsupportedAnimations !== 'boolean') throw new HttpError(400, '動きの解除指定が不正です');
  }
  if (type === 'set-text-style-hidden') {
    id(command.assetId);
    if (!Array.isArray(command.hidden) || command.hidden.length > 200) throw new HttpError(400, '表示設定が不正です');
    for (const value of command.hidden) integer(value);
  }
  // 追加パックの一覧登録だけがこの経路を使う。保存済みバイトとの一致は /command の実行前に確かめる。
  if (type === 'register-assets') {
    if (!Array.isArray(command.assets) || !command.assets.length || command.assets.length > 20) throw new HttpError(400, '登録する素材の一覧が不正です');
    for (const value of command.assets) {
      const asset = object(value); id(asset.id);
      if (asset.kind !== 'component') throw new HttpError(400, 'この操作で登録できるのは描画部品だけです');
    }
  }
  // 音声補正の参照切替。形だけをここで見る（素材の実在・音声ストリームの一致は文書側が持つ）。
  if (type === 'replace-audio-source') { id(command.trackId); id(command.fromAssetId); id(command.toAssetId); }
  // 文字スタイルの参照切替。形だけをここで見る（資産の実在・部品かどうかは文書側が持つ）。
  if (type === 'replace-text-style-asset') { id(command.fromAssetId); id(command.toAssetId); }
  if (type === 'batch') {
    if (depth >= 4 || !Array.isArray(command.commands) || command.commands.length > MAX_SEQUENCE_COMMAND_LEAVES) throw new HttpError(400, 'まとめる編集操作が多すぎます');
    for (const child of command.commands) {
      const parsed = editRequest({ ...body, command: child }, options, depth + 1, budget);
      if (parsed.command.type === 'undo' || parsed.command.type === 'redo') throw new HttpError(400, '履歴操作はまとめて実行できません');
    }
  }
  if (['split', 'delete', 'move', 'unlink'].includes(String(type))
    && (!Array.isArray(command.clipIds) || !command.clipIds.every(v => typeof v === 'string' && v.length))) throw new HttpError(400, '対象クリップの一覧が不正です');
  if (command.linked !== undefined && typeof command.linked !== 'boolean') throw new HttpError(400, '連動設定が不正です');
  if (type === 'ripple-delete') { integer(command.startFrame); integer(command.endFrame); }
  if(type==='resize-cut-boundary')validateResizeCutBoundaryCommand(command);
  if(type==='adopt-source-gap')validateAdoptSourceGap(command);
  if(type==='restore-cut') {id(command.entryId);validateRestoreCutCommand(command);}
  if(type==='fill-cut-captions')id(command.templateClipId);
  if(type==='split-caption'){id(command.clipId);integer(command.frame);if(typeof command.leftText!=='string'||typeof command.rightText!=='string')throw new HttpError(400,'字幕本文が不正です');}
  if(type==='merge-captions'){id(command.firstClipId);id(command.secondClipId);}
  if(type==='create-camera-group'){
    id(command.groupId);
    if(!Array.isArray(command.videoIds)||command.videoIds.length<2||command.videoIds.length>MAX_CAMERA_ANGLES)
      throw new HttpError(400,'アングルの映像を2〜4本指定してください。');
    for(const videoId of command.videoIds)id(videoId);
    if(command.audioId!==null)id(command.audioId);
  }
  if(type==='switch-camera-angle'){
    id(command.groupId);integer(command.frame);
    if(!isCameraAngleNumber(command.angle))throw new HttpError(400,'アングルの番号が不正です。');
  }
  if (type === 'split' || type === 'trim') integer(command.frame);
  if (type === 'move' && !Number.isSafeInteger(command.deltaFrames)) throw new HttpError(400, '移動量が不正です');
  if (type === 'trim' && command.edge !== 'start' && command.edge !== 'end') throw new HttpError(400, 'トリム端点が不正です');
  // 詰める（リップル）の切替。省略は従来動作。受理集合は union 導出のまま（コマンド型は増えない）。
  if (type === 'trim' && command.ripple !== undefined && typeof command.ripple !== 'boolean') throw new HttpError(400, '詰める指定が不正です');
  if (type === 'trim' || type === 'update-clip') id(command.clipId);
  if(type==='set-media-direction'){
    id(command.clipId);
    if(typeof command.reverse!=='boolean'||Object.keys(command).some(key=>!['type','clipId','reverse','rate'].includes(key)))
      throw new HttpError(400,'再生方向の指定が不正です');
    if(command.rate!==undefined)nativeSpeedRate(command.rate);
  }
  if(type==='set-media-ramp'){
    id(command.clipId);
    if(Object.keys(command).some(key=>!['type','clipId','rates'].includes(key)))throw new HttpError(400,'速度点の指定が不正です');
    if(command.rates!==null){
      const rates=object(command.rates);
      if(Object.keys(rates).some(key=>!['start','end','firstFrame','lastFrame'].includes(key)))throw new HttpError(400,'速度点の指定が不正です');
      nativeSpeedRate(rates.start);nativeSpeedRate(rates.end);
      if(rates.firstFrame!==undefined)integer(rates.firstFrame);
      if(rates.lastFrame!==undefined)integer(rates.lastFrame);
    }
  }
  if (type === 'add-track') {
    const track=object(command.track);
    const motionLane=options.libraryPlacement && track.kind==='visual' && track.name===MOTION_TRACK_NAME;
    if (normalizeTrackName(track.name)===MOTION_TRACK_NAME && !motionLane) throw new HttpError(400,RESERVED_TRACK_NAME_REASON);
    if (command.index !== undefined) integer(command.index);
  }
  if (type === 'insert' && !Array.isArray(command.clips)) throw new HttpError(400, '挿入クリップの一覧が不正です');
  if (type === 'set-material-folder') {
    id(command.folderId);
    if(command.parentId!==undefined&&command.parentId!==null)id(command.parentId);
    if(command.expectedParentId!==undefined&&command.expectedParentId!==null)id(command.expectedParentId);
    if(command.expectedName!==undefined&&typeof command.expectedName!=='string')throw new HttpError(400,'編集前の素材フォルダ名が不正です');
    if(command.name!==undefined||command.parentId===undefined){
      const name=normalizeMaterialFolderName(command.name);
      if (!name || name.length>MAX_MATERIAL_FOLDER_NAME || /[\x00-\x1f\x7f]/.test(name)) throw new HttpError(400,'素材フォルダの名前が不正です');
    }
  }
  if (type === 'move-material-to-folder') {
    id(command.assetId);
    if (command.folderId!==null) id(command.folderId);
  }
  if(type==='set-track-mix'){id(command.trackId);if(!isAudioTrackMix(command.mix))throw new HttpError(400,'トラックの音量とパンが不正です');}
  if (type === 'rename-track') {
    id(command.trackId);
    const name=normalizeTrackName(command.name);
    if (!name) throw new HttpError(400,'トラックの名前が不正です');
    if (name===MOTION_TRACK_NAME) throw new HttpError(400,RESERVED_TRACK_NAME_REASON);
  }
  if (type === 'set-track-enabled') { id(command.trackId); if (typeof command.enabled !== 'boolean') throw new HttpError(400, 'トラック設定が不正です'); }
  if (type === 'move-track') { id(command.trackId); integer(command.index); }
  if (type === 'remove-track') id(command.trackId);
  // 保存したスタイルの試し当て。葉としては 1 件、対象は MAX_CLIP_ATTRIBUTE_TARGETS まで。対象の妥当性（自由テロップか等）は文書側が見る。
  if (type === 'restyle-captions') {
    if (depth > 0) throw new HttpError(400, '字幕の見た目の一括変更はまとめて実行できません');
    if (Object.keys(command).some(key => !['type', 'clipIds', 'includeHandAdjusted', 'style'].includes(key))) throw new HttpError(400, '要求の形式が不正です');
    if (!Array.isArray(command.clipIds) || ('includeHandAdjusted' in command && !Array.isArray(command.includeHandAdjusted))) throw new HttpError(400, '要求の形式が不正です');
    const requested = [...command.clipIds, ...((command.includeHandAdjusted as unknown[] | undefined) ?? [])];
    if (!requested.length || requested.length > MAX_CLIP_ATTRIBUTE_TARGETS || new Set(requested).size !== requested.length)
      throw new HttpError(400, '一度に当てる字幕を減らしてください。');
    for (const value of requested) id(value);
    if (!approvedCaptionStyleSchema.safeParse(command.style).success) throw new HttpError(400, 'スタイルの値が不正です');
  }
  if (type === 'update-clip') {
    const patch = object(command.patch);
    if ('editGroupId' in patch && patch.editGroupId !== null) id(patch.editGroupId);
    if ('labelColor' in patch && patch.labelColor !== null && !isSequenceLabelColor(patch.labelColor)) throw new HttpError(400, 'クリップのラベル色が不正です');
    if ('enabled' in patch && typeof patch.enabled !== 'boolean') throw new HttpError(400, 'クリップの有効状態が不正です');
  }
  if (type === 'update-clip-attributes') {
    if (command.intent !== undefined && command.intent !== 'gain' && command.intent !== 'reset')
      throw new HttpError(400, '属性変更の種類が不正です');
    if (!Array.isArray(command.updates) || !command.updates.length)
      throw new HttpError(400, '貼り付ける属性の形式が不正です');
    budget.attributeTargets += command.updates.length;
    if (budget.attributeTargets > MAX_CLIP_ATTRIBUTE_TARGETS)
      throw new HttpError(400, '一度に反映するクリップを減らしてください。');
    const ids = new Set<string>();
    for (const update of command.updates) {
      const fields = object(update), clipId = id(fields.clipId);
      if (ids.has(clipId) || Object.keys(fields).length !== 2)
        throw new HttpError(400, '貼り付ける属性の形式が不正です');
      ids.add(clipId);
      if ('visual' in fields) {
        if (command.intent === 'gain') throw new HttpError(400, '音量の属性が必要です');
        object(fields.visual);
      }
      else if (typeof fields.gainDb !== 'number' || !Number.isFinite(fields.gainDb) || (command.intent === 'reset' && fields.gainDb !== 0))
        throw new HttpError(400, '貼り付ける属性の形式が不正です');
    }
  }
  // 使用箇所の差し替え（素材の試し差し替えの採用）。葉としては1件で、片の数は live と退避の合計で MAX_USAGE_SWAP_TARGETS まで。
  // 形だけをここで見る（クリップ・退避の実在・中身の妥当性は文書側の検証が持つ）。
  if (type === 'swap-usage-content') {
    // batch の中には入れない（1回の送信で書き換えられる片を MAX_USAGE_SWAP_TARGETS に保つ）。
    if (depth > 0) throw new HttpError(400, '使用箇所の差し替えはまとめて実行できません');
    if (!Array.isArray(command.live) || !Array.isArray(command.archived)) throw new HttpError(400, '要求の形式が不正です');
    if (command.live.length + command.archived.length > MAX_USAGE_SWAP_TARGETS) throw new HttpError(400, 'まとめる編集操作が多すぎます');
    const target = (value: unknown, keys: string[]) => {
      const item = object(value);
      if (Object.keys(item).some(key => !keys.includes(key))) throw new HttpError(400, '差し替えの変更内容が不正です');
      const patch = object(item.patch);
      if (Object.keys(patch).some(key => !['name', 'content'].includes(key)) || (patch.name !== undefined && typeof patch.name !== 'string')) throw new HttpError(400, '差し替えの変更内容が不正です');
      object(patch.content); return item;
    };
    for (const value of command.live) id(target(value, ['clipId', 'patch']).clipId);
    for (const value of command.archived) { const item = target(value, ['entryId', 'clipId', 'patch']); id(item.entryId); id(item.clipId); }
  }
  if(type==='set-ducking'){
    const patch=object(command.patch);
    if(Object.keys(patch).some(key=>!['enabled','strength'].includes(key))||('enabled' in patch&&typeof patch.enabled!=='boolean')
      ||('strength' in patch&&!['weak','mid','strong'].includes(String(patch.strength))))throw new HttpError(400,'BGMの自動音量調整の設定が不正です');
  }
  if(type==='set-script' && command.script!==null)object(command.script);
  return { sessionId: id(body.sessionId), executionId: id(body.executionId), expectedRevision: integer(body.expectedRevision), command: command as EditRequest['command'] };
}
