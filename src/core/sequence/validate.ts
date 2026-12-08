import {isCameraAngleNumber} from './cameraAngles';
import {isExtraVisualMasks,isVisualMask} from './visualMask';
import {isAudioTrackMix} from './audioTrackMix';
import {isKeyInterpolation} from './keyframeInterpolation';
import {isLegacyCaptionPolicy} from './legacyCaptionContinuations';
import { SequenceError } from './errors';
import { scriptDocumentSchema } from '../scriptAlignment';
import { hasMappedMedia, hasRateRamp, mediaSourceRange } from './mediaSourceTime';
import { CROP_EDGES, MAX_MATERIAL_FOLDERS, MAX_MATERIAL_FOLDER_NAME, VISUAL_KEYFRAME_PROPERTIES, isClipBlendMode, isSequenceLabelColor, clipEnd, isMediaContent, sourceTimeAt, type SequenceClip, type SequenceDocument, type SourceAnchor } from './model';
import { compareTime, isRational, rational, ZERO, type Rational } from './time';
import {textComponentId} from './textStyle';
import {TELOP_ANIMATION_IDS, type TelopAnimation} from '../types';
import {validateNativeSpeedMetadata} from './speedMetadata';
import {validateInsertOwnSpeed} from './insertOwnSpeed';
import {validateCutArchive} from './cutArchive';
import {shapeExtrasIssue,TEXT_LIMITS,textExtrasIssue,visualLookIssue} from './renderExtras';
import {validateEditNotes} from './editNotes';
import {validateRippleCompletion} from './rippleCompletion';
import {validateDocumentOwnership} from './rippleOwnershipContext';
import {MAX_RELATIVE_VOLUME_LEVEL,MAX_VOLUME_POINTS} from './audioVolumeCurve';
import { enabledClipFilter } from './clipEnabled';
import { isColorCurves } from '../colorCurves';
import { isChromaKey } from './chromaKey';
import { isSelectiveHsl } from '../colorHsl';
import { isClipAudioEffects } from './clipAudioEffects';

function fail(message: string, targets: string[] = []): never {
  throw new SequenceError('INVALID_DOCUMENT', message, targets);
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function text(v: unknown): v is string { return typeof v === 'string' && v.length > 0; }
function id(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
}
function integer(v: unknown, min = 0): v is number { return Number.isSafeInteger(v) && (v as number) >= min; }
function time(v: unknown, positive = false): v is Rational {
  return isRational(v) && (positive ? v.num > 0 : v.num >= 0);
}
function uniqueIds(items: unknown[], label: string): void {
  const ids = new Set<string>();
  for (const value of items) {
    if (!record(value) || !id(value.id)) fail(`${label}のIDが不正です`);
    if (ids.has(value.id)) fail(`${label}のIDが重複しています`, [value.id]);
    ids.add(value.id);
  }
}

/** Also rejects cycles/non-finite values before canonical JSON can lose information.
 *  `known` にある部分木は検証済み（trusted 文書の一部）なので下りない。 */
function jsonValue(value: unknown, stack = new Set<object>(), known?: ReadonlySet<object>): void {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('保存する数値にNaNまたはInfinityがあります');
    return;
  }
  if (typeof value !== 'object') fail('保存できない値が含まれています');
  if (known?.has(value)) return;
  if (stack.has(value)) fail('編集データが循環参照しています');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    fail('保存データには通常のJSONオブジェクトが必要です');
  }
  stack.add(value);
  if (Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) fail('配列に未定義の要素または余分な属性があります');
  }
  for (const child of Object.values(value)) {
    if (Array.isArray(value) && child === undefined) fail('配列に未定義の値があります');
    jsonValue(child, stack, known);
  }
  stack.delete(value);
}

/** trusted 文書の、別の文書からも参照され得る部分（各節と、一覧の要素）。同じ参照なら検証済みとして扱う。 */
function trustedObjects(trusted: SequenceDocument): Set<object> {
  const known = new Set<object>();
  const add = (value: unknown) => { if (typeof value === 'object' && value !== null) known.add(value); };
  for (const value of Object.values(trusted)) add(value);
  for (const list of [trusted.clips, trusted.assets, trusted.tracks, trusted.transitions, trusted.transcripts, trusted.editNotes ?? [], trusted.cutArchive?.entries ?? []]) for (const item of list) add(item);
  return known;
}

/** Pure structural + cross-reference validation; disk/media availability is separate.
 *  `trusted` は検証済みで以後書き換えられない文書（命令の入力など）。それと同じ参照の部分は再検査を省く（第3弾の差分検証）。
 *  省くのは「その部分と、その検査が読む他の節の両方が同じ参照」の時だけ。節をまたぐ検査（ID の重複・字幕の対応・転換・重なり）は毎回行う。 */
export function validateSequenceDocument(value: unknown, trusted?: SequenceDocument): asserts value is SequenceDocument {
  // 自分自身を基準にはしない（同じオブジェクトを書き換えて検証し直す呼び手が、何も検査されない・古い写しを受け取ることのないように）。
  validateDocument(value, undefined, trusted === value ? undefined : trusted);
}

// shared is only supplied for internally constructed archive graphs whose common
// objects have already passed this invocation. No cross-call or mutable cache.
// known は trustedObjects(trusted)（呼び手が正規化にも使う時は 1 回だけ作って渡す）。
function validateDocument(value: unknown, shared?: SequenceDocument, trusted?: SequenceDocument, known?: ReadonlySet<object>): asserts value is SequenceDocument {
  if (!shared) jsonValue(value, new Set(), trusted ? known ?? trustedObjects(trusted) : undefined);
  if (!record(value) || (value.schemaVersion !== 2 && value.schemaVersion !== 3) || !id(value.id) || !text(value.name)) fail('編集データの形式が不正です');
  if (!integer(value.revision) || !integer(value.sequenceEndFrame) || !time(value.fps, true)) fail('編集データの時刻または版が不正です');
  if (!record(value.resolution) || !integer(value.resolution.width, 1) || !integer(value.resolution.height, 1)) fail('解像度が不正です');
  if(value.sequenceFormatFixed!==undefined&&value.sequenceFormatFixed!==true)fail('シーケンスの書式設定が不正です');
  if (!text(value.background)) fail('背景色がありません');
  for (const key of ['assets', 'tracks', 'clips', 'transitions', 'transcripts']) {
    if (!Array.isArray(value[key])) fail(`${key}の一覧がありません`);
  }
  if (!record(value.ducking) || typeof value.ducking.enabled !== 'boolean'
    || !['weak', 'mid', 'strong'].includes(String(value.ducking.strength))) fail('ダッキング設定が不正です');
  const doc = value as unknown as SequenceDocument;
  uniqueIds(doc.assets, '素材'); uniqueIds(doc.tracks, 'トラック');
  uniqueIds(doc.clips, 'クリップ'); uniqueIds(doc.transitions, '転換');

  const folderIds = new Set<string>();
  if (doc.materialFolders !== undefined) {
    if (!Array.isArray(doc.materialFolders) || doc.materialFolders.length > MAX_MATERIAL_FOLDERS) fail('素材フォルダの一覧が不正です');
    const names = new Set<string>();
    const parents = new Map<string,string>();
    for (const folder of doc.materialFolders) {
      if (!record(folder) || !id(folder.id) || !text(folder.name) || folder.name.length>MAX_MATERIAL_FOLDER_NAME
        || folder.name !== folder.name.trim() || /[\x00-\x1f\x7f]/.test(folder.name) || folderIds.has(folder.id)
        || (folder.parentId!==undefined&&!id(folder.parentId))) {
        fail('素材フォルダの名前またはIDが不正です');
      }
      const siblingName=JSON.stringify([folder.parentId??null,folder.name]);
      if(names.has(siblingName))fail('同じ場所に同名の素材フォルダがあります');
      folderIds.add(folder.id); names.add(siblingName);
      if(folder.parentId!==undefined)parents.set(folder.id,folder.parentId);
    }
    const checked=new Set<string>();
    for(const folderId of parents.keys()){
      const chain=new Set<string>();
      for(let current:string|undefined=folderId;current!==undefined&&!checked.has(current);current=parents.get(current)){
        if(!folderIds.has(current))fail('親の素材フォルダが見つかりません');
        if(chain.has(current))fail('素材フォルダを自分または子フォルダの中へ移動できません');
        chain.add(current);
      }
      for(const member of chain)checked.add(member);
    }
  }
  const trustedAssets = (shared?.assets === doc.assets && shared.materialFolders === doc.materialFolders)
    || (trusted?.assets === doc.assets && trusted.materialFolders === doc.materialFolders);
  for (const asset of trustedAssets ? [] : doc.assets) {
    if (asset.materialFolderId !== undefined && ((asset.kind!=='media'&&asset.kind!=='image')||!folderIds.has(asset.materialFolderId))) {
      fail('素材のフォルダが見つかりません',[asset.id]);
    }
    if (!['media', 'image', 'lut', 'component'].includes(asset.kind) || !text(asset.name) || !text(asset.fingerprint)
      || !text(asset.file) || asset.file.startsWith('/') || asset.file.includes('\\') || asset.file.includes(':')
      || asset.file.split('/').some(s => s === '..' || s === '.' || !s) || !Array.isArray(asset.streams)) {
      fail('素材の情報または保存先が不正です', [asset.id]);
    }
    if (asset.origin !== undefined) {
      const o = asset.origin as unknown as Record<string, unknown>;
      if (!record(o)) fail('素材の由来が不正です', [asset.id]);
      const kind = o.kind;
      if (kind === 'audio-fix') {
        if (Object.keys(o).some(k => !['kind', 'from', 'fix'].includes(k))
          || !id(o.from) || o.from === asset.id
          || !['denoise', 'normalize'].includes(String(o.fix))) fail('素材の由来が不正です', [asset.id]);
      } else if (kind === 'import') {
        if (Object.keys(o).some(k => !['kind', 'role'].includes(k))
          || !['music', 'effect'].includes(String(o.role))) fail('素材の由来が不正です', [asset.id]);
      } else {
        fail('素材の由来が不正です', [asset.id]);
      }
    }
    const indices = new Set<number>();
    if(asset.textStyleCatalog!==undefined) {
      const catalog=asset.textStyleCatalog;
      // packId/version/componentHash are optional (pre-T0b catalogs have none); validate format only when present.
      if(asset.kind!=='component'||!record(catalog)||!['builtin','project','installed'].includes(catalog.source)
        ||(catalog.packId!==undefined&&!/^[A-Za-z0-9._-]{1,80}$/.test(String(catalog.packId)))
        ||(catalog.version!==undefined&&!/^[A-Za-z0-9._-]{1,80}$/.test(String(catalog.version)))
        ||(catalog.componentHash!==undefined&&!/^[a-f0-9]{16}$/.test(String(catalog.componentHash)))
        ||(catalog.animations!==undefined&&(!Array.isArray(catalog.animations)||catalog.animations.length>64
          ||catalog.animations.some(id=>!TELOP_ANIMATION_IDS.includes(id as TelopAnimation))))
        ||!Array.isArray(catalog.entries)||!catalog.entries.length||catalog.entries.length>200)
        fail('文字スタイルの一覧が不正です',[asset.id]);
      const styleIds=new Set<number>();
      for(const entry of catalog.entries) {
        // entry.animations はスタイル単位の能力宣言（裁定 5）。未定義＝宣言なしでカタログ単位へ落ちる（旧文書）。
        if(!record(entry)||!integer(entry.id,1)||!text(entry.name)||entry.name.length>120||styleIds.has(entry.id)
          ||(entry.animations!==undefined&&(!Array.isArray(entry.animations)||entry.animations.length>64
            ||entry.animations.some(id=>!TELOP_ANIMATION_IDS.includes(id as TelopAnimation)))))fail('文字スタイルの一覧が不正です',[asset.id]);
        styleIds.add(entry.id);
      }
    }
    for (const stream of asset.streams) {
      if (!record(stream) || !integer(stream.index) || indices.has(stream.index)
        || !['video', 'audio'].includes(String(stream.kind)) || !time(stream.duration, true) || !text(stream.codec)) {
        fail('素材ストリームの情報が不正です', [asset.id]);
      }
      indices.add(stream.index);
      if (stream.kind === 'video' && (!time(stream.frameRate, true)
        || (stream.nominalFrameRate !== undefined && !time(stream.nominalFrameRate, true))
        || !integer(stream.width, 1) || !integer(stream.height, 1))) {
        fail('映像ストリームの寸法またはfpsが不正です', [asset.id]);
      }
      if (stream.kind === 'audio' && (!integer(stream.sampleRate, 1) || !integer(stream.channels, 1))) {
        fail('音声ストリームの情報が不正です', [asset.id]);
      }
    }
    if ((asset.kind === 'media') !== (asset.streams.length > 0)) fail('素材の種類とストリームが一致しません', [asset.id]);
  }
  const assets = new Map(doc.assets.map(a => [a.id, a]));
  const tracks = new Map(doc.tracks.map(t => [t.id, t]));
  let trackOrder:Map<string,number>|undefined;
  const clips = new Map(doc.clips.map(c => [c.id, c]));
  if (doc.rendering !== undefined && (!record(doc.rendering)
    || (doc.rendering.telopComponentAssetId !== undefined && assets.get(doc.rendering.telopComponentAssetId)?.kind !== 'component')
    || (doc.rendering.imageComponentAssetId !== undefined && assets.get(doc.rendering.imageComponentAssetId)?.kind !== 'component')
    || (doc.rendering.telopBottomOffset !== null && typeof doc.rendering.telopBottomOffset !== 'number')
    || (doc.rendering.telopFontSize !== null && (typeof doc.rendering.telopFontSize !== 'number' || doc.rendering.telopFontSize <= 0)))) fail('字幕描画部品の参照が不正です');
  if (doc.rendering?.staticFiles !== undefined) {
    if (!record(doc.rendering.staticFiles)) fail('描画部品の素材対応表が不正です');
    for (const [file, assetId] of Object.entries(doc.rendering.staticFiles)) {
      if (!file || file.includes('\\') || file.includes(':') || file.split('/').some(part => !part || part === '.' || part === '..')
        || !assets.has(assetId)) fail('描画部品の素材参照が不正です');
    }
  }
  for (const track of doc.tracks) {
    if (!['visual', 'audio'].includes(track.kind) || !text(track.name) || typeof track.enabled !== 'boolean') fail('トラックの形式が不正です', [track.id]);
    if(track.mix!==undefined&&(track.kind!=='audio'||!isAudioTrackMix(track.mix)))fail('トラックの音量とパンが不正です',[track.id]);
  }
  // クリップ単体の検査が読むのは、そのクリップと assets・tracks・fps・rendering。全部が trusted と同じ参照なら結果も同じ。
  const knownClips = trusted && trusted.assets === doc.assets && trusted.tracks === doc.tracks && trusted.fps === doc.fps && trusted.rendering === doc.rendering
    ? new Set<unknown>(trusted.clips) : undefined;
  for (const clip of doc.clips) {
    if (knownClips?.has(clip)) continue;
    if (!text(clip.name) || !integer(clip.startFrame) || !integer(clip.durationFrames, 1)
      || !integer(clipEnd(clip)) || !record(clip.content) || !record(clip.clock)
      || !isRational(clip.clock.offset) || !time(clip.clock.rate, true) || !time(clip.clock.duration, true)
      || (clip.labelColor !== undefined && !isSequenceLabelColor(clip.labelColor))
      || (clip.enabled !== undefined && typeof clip.enabled !== 'boolean')
      || (clip.editGroupId !== undefined && !id(clip.editGroupId))
      || (clip.linkGroupId !== undefined && !id(clip.linkGroupId))
      || (clip.continuationGroupId !== undefined && !id(clip.continuationGroupId))) fail('クリップの形式が不正です', [clip.id]);
    const track = tracks.get(clip.trackId);
    const content = clip.content;
    if(clip.cameraAngle!==undefined&&(content.kind!=='video'||!record(clip.cameraAngle)||
      !id(clip.cameraAngle.groupId)||!isCameraAngleNumber(clip.cameraAngle.number)||
      Object.keys(clip.cameraAngle).some(key=>key!=='groupId'&&key!=='number')))
      fail('アングルの記録が不正です',[clip.id]);
    if (!track || (content.kind === 'audio' ? track.kind !== 'audio' : track.kind !== 'visual')) fail('クリップのトラックが不正です', [clip.id]);
    if (isMediaContent(content)) {
      const asset = assets.get(content.assetId);
      const stream = asset?.streams.find(s => s.index === content.streamIndex && s.kind === content.kind);
      if (asset?.kind !== 'media' || !stream || !time(content.sourceIn) || !time(content.rate, true)) fail('映像・音声の素材参照が不正です', [clip.id]);
      const looping = content.kind === 'audio' && content.loop;
      if (content.direction !== undefined && content.direction !== 'reverse') fail('素材の再生方向が不正です', [clip.id]);
      const ramp=content.rateRamp;
      const validRampRate=(value:unknown)=>time(value,true)&&compareTime(value,rational(1,10))>=0&&compareTime(value,rational(16))<=0;
      if(ramp!==undefined&&(!record(ramp)||!validRampRate(ramp.start)||!validRampRate(ramp.end)
        ||!integer(ramp.lengthFrames,1)||!Number.isSafeInteger(ramp.offsetFrames)||!Number.isSafeInteger(ramp.offsetFrames+clip.durationFrames)))
        fail('途中の速度変更の設定が不正です',[clip.id]);
      if (hasMappedMedia(clip) && (looping || clip.speed || clip.insertOwnSpeed || clip.legacyAudioContinuity || clip.legacyMainRole
        || compareTime(mediaSourceRange(clip, clip.startFrame, clipEnd(clip), doc.fps).end, stream.duration) > 0)) {
        fail('逆再生・途中の速度変更に必要な素材区間を確保できません', [clip.id]);
      }
      if (content.endBehavior !== undefined && content.endBehavior !== (content.kind === 'video' ? 'hold' : 'silence')) fail('素材終端の扱いが不正です', [clip.id]);
      if (content.kind === 'video' && content.heldSourceTime !== undefined &&
        (!time(content.heldSourceTime) || compareTime(content.heldSourceTime,stream.duration)>=0)) fail('静止するコマが素材の範囲外です', [clip.id]);
      if (!looping && compareTime(content.sourceIn, stream.duration) >= 0) fail('素材の開始位置が終端を越えています', [clip.id]);
      // A frame-aligned clip may include the final partial media frame. Validate the
      // last requested frame's timestamp; audio beyond EOF in that final frame is silence.
      if (!looping && content.endBehavior === undefined && compareTime(sourceTimeAt(clip, clipEnd(clip) - 1, doc.fps), stream.duration) >= 0) {
        fail('クリップが素材の終端を越えています', [clip.id]);
      }
      if (content.kind === 'audio') {
        const s = content.settings;
        if(content.audioEffects!==undefined&&!isClipAudioEffects(content.audioEffects))fail('クリップの音の効果が不正です',[clip.id]);
        const curve=content.volumeCurve;
        if(curve!==undefined&&(!Array.isArray(curve)||curve.length>MAX_VOLUME_POINTS||curve.some((point,i)=>
          !record(point)||!Number.isFinite(point.at)||Math.abs(point.at)>Number.MAX_SAFE_INTEGER||
          !Number.isFinite(point.level)||point.level<0||point.level>MAX_RELATIVE_VOLUME_LEVEL||(point.interpolation!==undefined&&!isKeyInterpolation(point.interpolation))||(i>0&&curve[i-1]!.at>=point.at))))
          fail('音量の点が不正です',[clip.id]);
        if (!record(s) || typeof s.muted !== 'boolean' || typeof s.gainDb !== 'number' || s.gainDb < -60 || s.gainDb > 12
          || !integer(s.fadeInFrames) || !integer(s.fadeOutFrames) || typeof content.loop !== 'boolean'
          || !['speech', 'music', 'effect'].includes(content.role) || (content.loop && content.role === 'speech')) {
          fail('音声クリップの設定が不正です', [clip.id]);
        }
      }
    } else if (content.kind === 'image') {
      if (assets.get(content.assetId)?.kind !== 'image') fail('画像素材がありません', [clip.id]);
      if (content.style !== undefined && !['plain', 'photo', 'infographic', 'overlay'].includes(content.style)) fail('画像スタイルが不正です', [clip.id]);
    } else if (content.kind === 'scene-fade') {
      if (!text(content.color) || !['head', 'tail', 'join'].includes(content.phase)) fail('場面フェードが不正です', [clip.id]);
    } else if (content.kind === 'telop' || content.kind === 'title') {
      if (!record(content.data) || typeof content.data.text !== 'string') fail('字幕の内容が不正です', [clip.id]);
      if (content.kind === 'title' && !record(content.style)) fail('タイトルのスタイルがありません', [clip.id]);
      if(content.kind==='telop') {
        const animation=(content.data as {animation?:unknown}).animation;
        if(animation!==undefined&&!(TELOP_ANIMATION_IDS as readonly unknown[]).includes(animation))fail('字幕のアニメーションが不正です',[clip.id]);
        if(content.textMode!==undefined&&!['free','component'].includes(content.textMode))fail('文字の書式モードが不正です',[clip.id]);
        if(content.textMode==='free'&&content.appearance===undefined)fail('自由書式の設定がありません',[clip.id]);
        if(content.componentAssetId!==undefined&&assets.get(content.componentAssetId)?.kind!=='component')fail('文字の描画部品がありません',[clip.id]);
        if(content.textMode==='component'&&assets.get(textComponentId(doc,content)??'')?.kind!=='component')fail('文字の描画部品がありません',[clip.id]);
      }
      if (content.kind === 'telop' && content.appearance !== undefined) {
        const a = content.appearance;
        if (!record(a) || !text(a.fontFamily) || a.fontFamily.length > 500
          || typeof a.fontSize !== 'number' || a.fontSize < 1 || a.fontSize > TEXT_LIMITS.fontSize
          || !integer(a.fontWeight, 100) || a.fontWeight > 900 || !text(a.color) || !text(a.strokeColor) || !text(a.background)
          || typeof a.strokeWidth !== 'number' || a.strokeWidth < 0 || a.strokeWidth > 40
          || typeof a.lineHeight !== 'number' || a.lineHeight < .5 || a.lineHeight > 5
          || typeof a.letterSpacing !== 'number' || Math.abs(a.letterSpacing) > 100
          || !['left', 'center', 'right'].includes(a.align)) fail('文字の書式が不正です', [clip.id]);
        const extras = textExtrasIssue(a);
        if (extras) fail(extras, [clip.id]);
      }
    } else if (content.kind === 'shape') {
      const d = content.data as unknown as Record<string, unknown>;
      const number = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
      if (!record(d) || !['arrow', 'line', 'rect', 'ellipse', 'triangle', 'angle'].includes(String(d.kind))
        || ![d.x1, d.y1, d.x2, d.y2].every(number) || !text(d.color)
        || !['thin', 'medium', 'thick'].includes(String(d.thickness))
        || (d.opacity !== undefined && (!number(d.opacity) || (d.opacity as number) < 0 || (d.opacity as number) > 1)))
        fail('図形の内容が不正です', [clip.id]);
      const shapeIssue = shapeExtrasIssue(content);
      if (shapeIssue) fail(shapeIssue, [clip.id]);
      const adjustment=content.adjustment;
      if(adjustment!==undefined&&(!record(adjustment)||d.opacity!==0||
        !Number.isFinite(adjustment.brightness)||adjustment.brightness<0||adjustment.brightness>200||
        !Number.isFinite(adjustment.saturation)||adjustment.saturation<0||adjustment.saturation>200||
        !Number.isFinite(adjustment.blur)||adjustment.blur<0||adjustment.blur>40))
        fail('調整レイヤーの設定が不正です',[clip.id]);
      if (d.kind === 'angle') {
        if (![d.x3, d.y3].every(number)) fail('分度器には3つ目の点が必要です', [clip.id]);
        const zero = (ax: number, ay: number, bx: number, by: number): boolean => ax === bx && ay === by;
        if (zero(d.x1 as number, d.y1 as number, d.x2 as number, d.y2 as number)
          || zero(d.x1 as number, d.y1 as number, d.x3 as number, d.y3 as number))
          fail('分度器の辺の長さが0です', [clip.id]);
      }
    } else fail('未対応のクリップ形式です', [clip.id]);
    if(clip.legacyMainRole!==undefined){
      const p=clip.legacyMainRole;
      if(!record(p)||Object.keys(p).some(k=>!['version','sourceFingerprint','kind','providerId','witnesses'].includes(k))||p.version!==1
       ||typeof p.sourceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(p.sourceFingerprint)||!['main','main-audio'].includes(p.kind)
       ||(p.kind==='main'?content.kind!=='video'||p.providerId!==undefined:content.kind!=='audio'||!id(p.providerId))||!Array.isArray(p.witnesses)||p.witnesses.length>4)fail('旧主映像の役割出典が不正です',[clip.id]);
      for(const w of p.witnesses){if(!record(w)||Object.keys(w).some(k=>!['clipId','edge','kind','providerId','assetId','streamIndex','sourceTime','rate'].includes(k))
       ||!id(w.clipId)||!['start','end'].includes(w.edge)||!['main','main-audio'].includes(w.kind)||!id(w.assetId)||!integer(w.streamIndex)||!time(w.sourceTime)||!time(w.rate,true)
       ||(w.kind==='main'?w.providerId!==undefined:!id(w.providerId)))fail('旧主映像の境界証拠が不正です',[clip.id]);}
    }
    if(clip.legacyCaptionContinuity!==undefined&&(content.kind!=='telop'||!isLegacyCaptionPolicy(clip.legacyCaptionContinuity)))fail('旧字幕の使用箇所・時計証拠が不正です',[clip.id]);
    if(clip.legacyAudioContinuity!==undefined){
      const p=clip.legacyAudioContinuity;
      if(!record(p)||Object.keys(p).some(k=>!['version','sourceFingerprint','ownerClipId','leftClampBridge'].includes(k))||p.version!==1
        ||typeof p.sourceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(p.sourceFingerprint)||!id(p.ownerClipId)||(p.leftClampBridge!==undefined&&p.leftClampBridge!==true)
        ||content.kind!=='audio'||!['music','effect'].includes(content.role))fail('旧音楽の使用箇所が不正です',[clip.id]);
    }
    if ('legacyId' in content && content.legacyId !== undefined && !integer(content.legacyId)) fail('旧部品の要素IDが不正です', [clip.id]);
    if (clip.visual !== undefined) {
      const v = clip.visual;
      if (!record(v) || !record(v.layout) || !record(v.layout.position) || typeof v.opacity !== 'number'
        || v.opacity < 0 || v.opacity > 1 || typeof v.layout.scale !== 'number' || v.layout.scale <= 0
        || typeof v.layout.position.x !== 'number' || typeof v.layout.position.y !== 'number'
        || typeof v.layout.rotation !== 'number' || typeof v.layout.flipH !== 'boolean' || typeof v.layout.flipV !== 'boolean'
        || !text(v.layout.background) || !Array.isArray(v.keyframes)) fail('映像の配置設定が不正です', [clip.id]);
      if (v.blendMode !== undefined && (!isClipBlendMode(v.blendMode) || content.kind === 'audio' ||
        content.kind === 'scene-fade' || (content.kind === 'shape' && content.adjustment))) {
        fail('描画モードの設定が不正です', [clip.id]);
      }
      if(v.trackMatte!==undefined){
        const matte=v.trackMatte;
        trackOrder??=new Map(doc.tracks.map((track,index)=>[track.id,index]));
        if(!record(matte)||!id(matte.trackId)||!['alpha','luma'].includes(String(matte.mode))||
          Object.keys(matte).length!==2||tracks.get(matte.trackId)?.kind!=='visual'||
          (trackOrder.get(matte.trackId)??-1)<=(trackOrder.get(clip.trackId)??-1)||
          content.kind==='audio'||content.kind==='scene-fade'||(content.kind==='shape'&&content.adjustment))
          fail('トラックマットには、このクリップより上の映像トラックを指定してください',[clip.id]);
      }
      if(v.mask!==undefined&&((content.kind!=='video'&&content.kind!=='image')||!isVisualMask(v.mask)))fail('切り抜きの形が不正です',[clip.id]);
      if(v.maskInverted!==undefined&&((content.kind!=='video'&&content.kind!=='image')||!isVisualMask(v.maskInverted)))fail('切り抜きの反転が不正です',[clip.id]);
      if(v.extraMasks!==undefined&&((content.kind!=='video'&&content.kind!=='image')||!isExtraVisualMasks(v.extraMasks)))fail('追加の切り抜きが不正です',[clip.id]);
      if(v.chromaKey!==undefined&&(content.kind!=='video'||!isChromaKey(v.chromaKey)))fail('抜く色の設定が不正です',[clip.id]);
      if (v.colorGrade?.curves !== undefined && ((content.kind !== 'video' && content.kind !== 'image') || !isColorCurves(v.colorGrade.curves))) {
        fail('色のカーブの設定が不正です', [clip.id]);
      }
      if (v.colorGrade?.selectiveHsl !== undefined && (content.kind !== 'video' || !isSelectiveHsl(v.colorGrade.selectiveHsl))) {
        fail('色相範囲の調整が不正です', [clip.id]);
      }
      if(v.frameFill!==undefined&&(v.frameFill!==true||(content.kind!=='video'&&content.kind!=='image')))
        fail('画面に合わせて拡大できるのは映像と画像だけです',[clip.id]);
      if (v.crop !== undefined && (content.kind !== 'video' || !record(v.crop)
        || Object.keys(v.crop).length !== CROP_EDGES.length
        || !CROP_EDGES.every(edge => typeof v.crop![edge] === 'number' && Number.isFinite(v.crop![edge])
          && v.crop![edge] >= 0 && v.crop![edge] <= 100))) fail('クロップの範囲が不正です', [clip.id]);
      for (const key of v.keyframes) {
        if (!record(key) || !time(key.frame) || !record(key.value)
          || (key.easing !== undefined && key.easing !== 'linear' && key.easing !== 'easeInOut') || (key.interpolation!==undefined&&!isKeyInterpolation(key.interpolation))) fail('キーフレームの形式が不正です', [clip.id]);
        const value=key.value;
        if((value.position!==undefined&&(!record(value.position)||typeof value.position.x!=='number'||typeof value.position.y!=='number'))
          ||(value.scale!==undefined&&(typeof value.scale!=='number'||value.scale<=0))
          ||(value.rotation!==undefined&&typeof value.rotation!=='number')
          ||(value.flipH!==undefined&&typeof value.flipH!=='boolean')||(value.flipV!==undefined&&typeof value.flipV!=='boolean')
          ||(value.opacity!==undefined&&(typeof value.opacity!=='number'||value.opacity<0||value.opacity>1)))fail('キーフレームの値が不正です',[clip.id]);
      }
      if(v.propertyKeyframes!==undefined){
        const tracks=v.propertyKeyframes;
        if(content.kind==='audio'||content.kind==='scene-fade'||(content.kind==='shape'&&content.adjustment)||
          !record(tracks)||!Object.keys(tracks).length||Object.keys(tracks).some(key=>!VISUAL_KEYFRAME_PROPERTIES.some(property=>property===key)))
          fail('項目ごとのキーフレーム設定が不正です',[clip.id]);
        for(const property of VISUAL_KEYFRAME_PROPERTIES){
          const keys=tracks[property];if(keys===undefined)continue;
          if(!Array.isArray(keys)||!keys.length||keys.length>4096)fail('項目ごとの点の数が不正です',[clip.id]);
          for(const [index,key] of keys.entries()){
            if(!record(key)||!time(key.frame)||!record(key.value)||Object.keys(key.value).length!==1||
              (index>0&&compareTime(keys[index-1]!.frame,key.frame)>=0)||
              (key.interpolation!==undefined&&!isKeyInterpolation(key.interpolation)))
              fail('項目ごとの点の時刻が不正です',[clip.id]);
            const value=key.value[property];
            const finite=(number:unknown):number is number=>typeof number==='number'&&Number.isFinite(number);
            if(property==='position'?!record(value)||!finite(value.x)||!finite(value.y):
              !finite(value)||(property==='scale'&&value<=0)||(property==='opacity'&&(value<0||value>1)))
              fail('項目ごとの点の値が不正です',[clip.id]);
          }
        }
      }
      if (v.keyframeClock !== undefined && (!record(v.keyframeClock) || !isRational(v.keyframeClock.offset)
        || !time(v.keyframeClock.rate, true) || !time(v.keyframeClock.duration, true))) fail('キーフレームの時計が不正です', [clip.id]);
      if(v.propertyKeyframesOutside!==undefined&&(!record(v.propertyKeyframesOutside)||
        Object.entries(v.propertyKeyframesOutside).some(([property,outside])=>
          !(VISUAL_KEYFRAME_PROPERTIES as readonly string[]).includes(property)||(outside!=='base'&&outside!=='hold'))))
        fail('時計印の点の範囲外の設定が不正です',[clip.id]);
      if (v.keyframesOutside !== undefined && v.keyframesOutside !== 'base' && v.keyframesOutside !== 'hold') fail('キーフレーム範囲外の設定が不正です', [clip.id]);
      if (v.lut !== undefined && (!record(v.lut) || assets.get(v.lut.assetId)?.kind !== 'lut'
        || typeof v.lut.intensity !== 'number' || v.lut.intensity < 0 || v.lut.intensity > 1)) fail('LUTの設定が不正です', [clip.id]);
      const lookIssue = visualLookIssue(v, content.kind);
      if (lookIssue) fail(lookIssue, [clip.id]);
    }
  }
  for (const clip of doc.clips) {
    const raw: unknown = clip.anchor;
    if (raw === undefined) continue;
    if (!record(raw) || !['source', 'timeline'].includes(String(raw.kind))) fail('字幕の参照形式が不正です', [clip.id]);
    if (raw.kind === 'timeline') continue;
    const a = raw as unknown as SourceAnchor;
    const target = clips.get(a.clipOccurrenceId);
    if (target && hasMappedMedia(target)) fail('逆再生・途中の速度変更を使う素材には字幕を結び付けられません', [clip.id, target.id]);
    if (!['speech', 'visual'].includes(a.role) || !target || !isMediaContent(target.content)
      || target.content.assetId !== a.sourceAssetId || !time(a.sourceStart) || !time(a.sourceEnd)
      || compareTime(a.sourceStart, a.sourceEnd) >= 0
      || (a.role === 'speech' ? target.content.kind !== 'audio' || target.content.role !== 'speech' : target.content.kind !== 'video')
      || clip.startFrame < target.startFrame || clipEnd(clip) > clipEnd(target)
      || compareTime(a.sourceStart, sourceTimeAt(target, clip.startFrame, doc.fps)) !== 0
      || compareTime(a.sourceEnd, sourceTimeAt(target, clipEnd(clip), doc.fps)) !== 0) {
      throw new SequenceError('BROKEN_REFERENCE', '字幕の素材と使用箇所の対応が不正です', [clip.id]);
    }
  }
  for (const transition of doc.transitions) {
    const out = clips.get(transition.outClipId);
    const incoming = transition.inClipId === undefined ? undefined : clips.get(transition.inClipId);
    if (!integer(transition.startFrame) || !integer(transition.durationFrames, 1)
      || !integer(transition.startFrame + transition.durationFrames)
      || !['crossfade', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'fadeBlack', 'fadeWhite'].includes(transition.kind)
      || (transition.audioCurve !== undefined && transition.audioCurve !== 'linear' && transition.audioCurve !== 'none')
      || !out || out.trackId !== transition.trackId) fail('転換の参照が不正です', [transition.id]);
    if ((transition.joinKey !== undefined && !text(transition.joinKey))
      || (transition.joinFrame !== undefined && !integer(transition.joinFrame))
      || (transition.joinKey === undefined) !== (transition.joinFrame === undefined)) fail('転換のつなぎ目の記録が不正です', [transition.id]);
    if (hasRateRamp(out) || (incoming && hasRateRamp(incoming)))
      fail('途中の速度変更を使うクリップに転換は使えません', [transition.id]);
    const end = transition.startFrame + transition.durationFrames;
    if (transition.kind === 'fadeBlack' || transition.kind === 'fadeWhite') {
      if (incoming || !['in', 'out'].includes(transition.edge ?? '') || transition.startFrame < out.startFrame || end > clipEnd(out)) fail('フェードの範囲が不正です', [transition.id]);
    } else {
      if (!incoming || incoming.id === out.id || incoming.trackId !== transition.trackId || transition.edge !== undefined
        || out.startFrame > incoming.startFrame || clipEnd(out) > clipEnd(incoming)
        || transition.startFrame !== incoming.startFrame || end !== clipEnd(out)) fail('転換の重なりが不正です', [transition.id]);
    }
  }
  for (const track of doc.tracks) {
    const items = doc.clips.filter(c => c.trackId === track.id).sort((a, b) => a.startFrame - b.startFrame);
    for (let i = 0; i < items.length; i++) {
      const a = items[i]!;
      for (let j = i + 1; j < items.length && items[j]!.startFrame < clipEnd(a); j++) {
        const b = items[j]!;
        const matches = doc.transitions.filter(t => t.trackId === track.id
          && ((t.outClipId === a.id && t.inClipId === b.id) || (t.outClipId === b.id && t.inClipId === a.id)));
        const third = items.slice(i + 1, j).some(c => clipEnd(c) > b.startFrame);
        if (matches.length !== 1 || third) throw new SequenceError('TRACK_COLLISION', '同じトラックのクリップが重なっています', [a.id, b.id]);
      }
    }
  }
  const transcriptKeys = new Set<string>();
  const knownTranscripts = (shared?.transcripts === doc.transcripts && shared.assets === doc.assets) || (trusted?.transcripts === doc.transcripts && trusted.assets === doc.assets);
  for (const transcript of knownTranscripts ? [] : doc.transcripts) {
    if (!record(transcript) || !Array.isArray(transcript.words)) fail('文字起こしの形式が不正です');
    const stream = assets.get(transcript.assetId)?.streams.find(s => s.index === transcript.streamIndex && s.kind === 'audio');
    const key = `${transcript.assetId}:${transcript.streamIndex}`;
    if (!stream || transcriptKeys.has(key)) fail('文字起こしの素材参照が不正です');
    transcriptKeys.add(key);
    uniqueIds(transcript.words, '単語');
    for (const word of transcript.words) {
      if (typeof word.text !== 'string' || !time(word.start) || !time(word.end)
        || compareTime(word.start, word.end) >= 0 || compareTime(word.end, stream.duration) > 0) fail('単語の時刻が不正です', [word.id]);
    }
  }
  if (doc.legacy !== undefined && (!record(doc.legacy) || !text(doc.legacy.sourceFingerprint)
    || !assets.has(doc.legacy.primaryAssetId) || !integer(doc.legacy.originalEndFrame))) fail('移行元の記録が不正です');
  // Explicit main tracks belong to the live document only; archive/window graphs never carry them (readArchivedCutGraph).
  if(!shared&&doc.main!==undefined){
    const main=doc.main as unknown;
    if(!record(main)||Object.keys(main).some(k=>!['videoTrackId','audioTrackId'].includes(k))||!id(main.videoTrackId)||tracks.get(main.videoTrackId)?.kind!=='visual'
      ||(main.audioTrackId!==undefined&&(!id(main.audioTrackId)||tracks.get(main.audioTrackId)?.kind!=='audio')))fail('メインのトラックの記録が不正です');
  }
  // 編集指示は生きている文書だけが持つ（退避・切り出しの文書は shared で呼ばれ、ここを通らない）。
  if(!shared)validateEditNotes(doc);
  if(doc.scriptDocument!==undefined && !scriptDocumentSchema.safeParse(doc.scriptDocument).success) fail('台本の形式が不正です');
  if(doc.textStylePrefs!==undefined){
    const prefs=doc.textStylePrefs as unknown as Record<string,unknown>;
    if(!record(prefs)||Object.keys(prefs).some(k=>k!=='hidden')||!record(prefs.hidden)
      ||Object.values(prefs.hidden).some(list=>!Array.isArray(list)||list.some(v=>!integer(v,1))))
      fail('文字スタイルの表示設定が不正です');
  }
  validateNativeSpeedMetadata(doc);
  validateInsertOwnSpeed(doc);
  validateRippleCompletion(doc);
  if(doc.legacy?.cutHistoryImport!==undefined){
    const marker=doc.legacy.cutHistoryImport;
    if(!record(marker)||Object.keys(marker).some(k=>!['version','sourceFingerprint'].includes(k))||marker.version!==1
      ||typeof marker.sourceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(marker.sourceFingerprint)||marker.sourceFingerprint!==doc.legacy.sourceFingerprint)fail('旧カットの引き継ぎ記録が不正です');
  }
  validateCutArchive(doc, graph => {if(!record(graph))fail('カット検証グラフが不正です');validateDocument({...graph,schemaVersion:2,rippleCompletion:undefined}, doc);});
  validateDocumentOwnership(doc);
  // Latent captions still own editable content. Validate the same clip schema
  // even when rounding currently produces no render clip. No metadata recursion.
  for(const provider of doc.clips)for(const ledger of provider.speed?.captions??[]){
    for(const source of [ledger.template,...ledger.parts.flatMap(p=>p.presentation?[p.presentation.template]:[])]){
      const template=structuredClone(source);
      if(template.visual&&ledger.keyframeClock)template.visual.keyframeClock={offset:ledger.keyframeClock.offset,rate:ledger.keyframeClock.slope,duration:ledger.keyframeClock.duration};
      const caption={...template,id:ledger.captionId,startFrame:0,durationFrames:1,clock:{offset:ledger.clock.offset,rate:ledger.clock.slope,duration:ledger.clock.duration}};
      validateSequenceDocument({...doc,schemaVersion:2,rippleCompletion:undefined,cutArchive:undefined,speed:undefined,insertOwnSpeed:undefined,clips:[caption],transitions:[],sequenceEndFrame:Math.max(1,doc.sequenceEndFrame)});
    }
  }
}

/**
 * 正規形（鍵の整列・有理数の約分・-0 の 0 化・undefined の鍵の除去）の写しを通常オブジェクトで返す。
 * 以前は null プロトタイプで作り JSON 往復で通常オブジェクトに戻していた（実案件 3 MB で往復 1 回 20 ms 前後）。
 * 通常オブジェクトへ直接書くので、"__proto__" という鍵だけは setter を避けて自前の属性として置く（JSON.parse と同じ結果）。
 */
/**
 * 正規形の写しの記憶（入力のオブジェクト・配列 → その写し）。使うのは「検証済みの兄弟文書（trusted）と同じ参照の部分」だけ
 * （`known`＝trustedObjects）。差分検証と同じ約束（trusted は書き換えられない）の範囲でだけ写しを作り直さず、trusted を渡さない
 * 呼び手（保存の直列化・試験・途中で書き換える文書）は従来どおり毎回作る。実案件 3 MB で命令 1 回の写し 約 30 ms → 数 ms（第4弾）。
 * 写しは不変（ScenePlan が凍結する。写しを書き換える呼び手は無い）。
 */
const canonicalCache = new WeakMap<object, unknown>();
function canonicalValue(value: unknown, known?: ReadonlySet<object>, memo = true): unknown {
  if (Array.isArray(value)) {
    if (known?.has(value)) { const hit = canonicalCache.get(value); if (hit !== undefined) return hit; }
    const copy = value.map(item => canonicalValue(item, known, memo)); if (memo) canonicalCache.set(value, copy); return copy;
  }
  if (!record(value)) return Object.is(value, -0) ? 0 : value;
  if (known?.has(value)) { const hit = canonicalCache.get(value); if (hit !== undefined) return hit; }
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  if (keys.length === 2 && keys[0] === 'den' && keys[1] === 'num' && isRational(value)) {
    const r = rational(value.num, value.den);
    return { den: r.den, num: r.num };
  }
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const child = canonicalValue(value[key], known, memo);
    if (key === '__proto__') Object.defineProperty(result, key, { value: child, enumerable: true, writable: true, configurable: true });
    else result[key] = child;
  }
  if (memo) canonicalCache.set(value, result);
  return result;
}
/** 検証して正規形の写しを返す（JSON 往復なし）。ScenePlan の写しや parseSequence が使う。結果は入力と構造を共有しない。
 *  `trusted` を渡すと、それと同じ参照の部分は再検査を省き、以前作った写しを共有する（写しは書き換えない）。 */
export function canonicalSequence(document: SequenceDocument, trusted?: SequenceDocument): SequenceDocument {
  if (trusted === document) trusted = undefined;
  const known = trusted ? trustedObjects(trusted) : undefined;
  validateDocument(document, undefined, trusted, known);
  return canonicalValue(document, known) as SequenceDocument;
}

/** `trusted` は検証済みの兄弟文書（命令の入力）。同じ参照の部分の再検査を省き、写しを共有する。 */
export function sequenceContentBytes(document: SequenceDocument, trusted?: SequenceDocument): string {
  if (trusted === document) trusted = undefined;
  const known = trusted ? trustedObjects(trusted) : undefined;
  validateDocument(document, undefined, trusted, known);
  const { revision: _revision, ...content } = document;
  return JSON.stringify(canonicalValue(content, known));
}
/**
 * sequenceContentBytes と同じ文字列を、検査と正規形の写しを作り直さずに返す。parseSequence・parseSequenceValue の戻り値
 * （検査済みで、すでに正規形の写し）を、書き換える前に渡す時だけ使う。正規形は冪等なので、写しをもう一度作っても同じ文字列になる。
 */
export function canonicalSequenceContentBytes(document: SequenceDocument): string {
  const { revision: _revision, ...content } = document;
  return JSON.stringify(content);
}
export function serializeSequence(document: SequenceDocument): string {
  validateSequenceDocument(document);
  return JSON.stringify(canonicalValue(document)) + '\n';
}
/** Explicit markers saved by the intermediate development build use the current marker list. */
export function migrateLegacyMarkerOrigins(value:unknown):void {
  if(!record(value)||!Array.isArray(value.editNotes))return;
  const ids=value.markerNoteIds===undefined?[]:value.markerNoteIds;
  const known=Array.isArray(ids)?new Set(ids):null;
  const migrated:unknown[]=[];
  for(const note of value.editNotes)if(record(note)){
    if(note.origin==='marker'&&typeof note.id==='string'&&known&&!known.has(note.id)){
      migrated.push(note.id);known.add(note.id);
    }
    delete note.origin;
  }
  if(migrated.length&&Array.isArray(ids))value.markerNoteIds=[...ids,...migrated];
}

export function parseSequence(text: string): SequenceDocument {
  let value: unknown;
  try { value = JSON.parse(text); } catch { fail('編集データのJSONを読み取れません'); }
  return parseSequenceValue(value);
}
/** parseSequence と同じ検査と正規形を、JSON.parse 済みの値から作る（文字列へ戻して読み直さない）。value は書き換わることがある。 */
export function parseSequenceValue(value: unknown): SequenceDocument {
  migrateLegacyMarkerOrigins(value);
  validateSequenceDocument(value);
  // 読み込んだ値はこの後どこからも参照されない（trusted にならない）ので、写しの記憶へ入れない（memo=false）。
  return canonicalValue(value, undefined, false) as SequenceDocument;
}

export function validateSourceSelection(document: SequenceDocument, clip: SequenceClip): void {
  if (clip.content.kind !== 'audio' || clip.content.settings.muted || !enabledClipFilter(document.tracks)(clip)) {
    throw new SequenceError('INAUDIBLE_SOURCE', '発話を再生する音声を選択してください', [clip.id]);
  }
  if (hasMappedMedia(clip)) throw new SequenceError('INAUDIBLE_SOURCE', '逆再生・途中の速度変更を使う音声は文字起こし・字幕同期に使えません', [clip.id]);
  if (compareTime(clip.content.rate, ZERO) <= 0) fail('音声の速度が不正です', [clip.id]);
}
