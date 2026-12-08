import {assertCameraCut,createCameraGroup} from './cameraAngles';
import {canTrimHiddenTail,EDGE_GAP_MARKER_NOTICE,edgeGapMovesNotes,sequenceEdgeGaps} from './sequenceEdgeGaps';
import {isAudioTrackMix} from './audioTrackMix';
import {seedRippleCompletion,updateRippleCompletion,type RippleCompletionPlan} from './rippleCompletion';
import {rememberOwnershipFragments,rememberOwnershipMerge,ownershipFragments,ownershipIdsFor,withOwnershipErrors,withOwnershipCommandIds,withOwnershipIds,createDocumentOwnershipIds,ownershipIdsInUse} from './rippleOwnershipContext';
import {assertRippleScopePreserved,planRippleScope,type RippleScopePlan} from './rippleScope';
import {fillCutCaptions} from './fillCutCaptions';
import {adoptLegacyCutHistory,type AdoptLegacyCutHistoryCommand} from './legacyCutBackfill';
import {registerProvenCutRoles} from './cutRegistration';
import {resizeCutBoundary,type ResizeCutBoundaryCommand} from './cutBoundary';
import {adoptSourceGap,type AdoptSourceGapCommand} from './adoptSourceGap';
export {readCutBoundaryGroup} from './cutBoundary';
export type {CutBoundarySelection,CutBoundaryTarget,CutBoundaryGroup,ResizeCutBoundaryCommand} from './cutBoundary';
import {isNativeSpeedCommandType,validateNativeSpeedCommand} from './speedCommandValidation';
import {applyCaptionCommand,type CaptionCommand} from './captionCommands';
import {applyInsertOwnCommand,rebindInsertOwnFragment,rebindInsertOwnCompletion,guardInsertOwnProperty,detachInsertOwnLinks,type InsertOwnCommand} from './insertOwnSpeed';
import {rememberTimingFragments} from './speedTimingBasis';
import {applyNativeSpeedCommand,type NativeSpeedCommand} from './speedCommands';
import {operationBasis,rebindOperationBasis} from './speedOperationBasis';
import {rebindSpeedInsert,rebindSpeedProperty} from './speedGeneric';
import {rebindSpeedStructure} from './speedStructural';
import {rebindSpeedTrim} from './speedTrim';
import {captionInputDigest,rebindCaptionContinuations,captionLedgers,refreshCaptionBaselines,speedProjectionForDocument,speedReservedIds,upgradeNativeSpeedMetadata} from './speedCaptionLedger';
import {rebindSpeedSplit} from './speedRebind';
import {textComponentId} from './textStyle';
import {planCaptionRestyle,restyledClip,restyleHandAdjustedIds} from './captionRestyle';
import {approvedCaptionStyleSchema,type ApprovedCaptionStyle} from '../../shared/referenceStyle';
import {assetAnimationSupport,supportsAnimation} from './telopAnimationSupport';
import type {TelopAnimationId} from '../telopAnimation';
import { SequenceError } from './errors';
import { legacyStaticFileNames, sequenceAssetReferences } from './assetReferences';
import { setMediaPlayback, setMediaRamp, type SetMediaDirection, type SetMediaRamp } from './mediaPlaybackEdit';
import { hasMappedMedia, isReverseMedia, mediaSourceBoundaryAt, mediaSourceRange } from './mediaSourceTime';
import { activeEditGroupIds, clipEnd, effectFrameAt, isMediaContent, normalizeMaterialFolderName, sourceTimeAt, type SequenceAsset, type SequenceClip, type SequenceDocument, type SequenceTrack, type AudioTrackMix, type SequenceTransition, type SourceTranscript } from './model';
import { sequenceContentBytes, validateSequenceDocument } from './validate';
import { addTime, compareTime, divideTime, frameSeconds, isRational, multiplyTime, rational, subtractTime, type Rational } from './time';
import {isUninitializedSequence} from './mainAppend';
import { MAX_CLIP_ATTRIBUTE_TARGETS, MAX_USAGE_SWAP_TARGETS, MOTION_TRACK_NAME, MOTION_TRACK_RENAME_REASON, normalizeTrackName, RESERVED_TRACK_NAME_REASON } from './commandTypes';
import { assertWholeUsage, type UsageSwapPatch } from './swapUsage';
import { scriptDocumentSchema, type ScriptDocument } from '../scriptAlignment';
import { transcriptIdentity } from './transcript';
import {editSceneFades,sceneFadeEndpoint,type SceneFadeTarget,type SceneFadeChange} from './sceneFadeEdits';
import {transitionJoins, transitionJoinKey} from './transitions';
import {registerNativeSpeedMetadata,type RegisterNativeSpeedCommand} from './speedMetadata';
import {archiveRippleCut,archiveReservedIds,rebindCutArchiveFragments,resolveCutBoundary,restoreArchivedCut,previewArchivedCut,fragmentGraph,type RestoreCutCommand} from './cutArchive';
import {validateSilenceRanges,type SilenceRange} from '../../shared/silenceCut';
import {rebindClipReferences,rippleTrimPlan,type RippleTrimPlan,type TrimCommand} from './rippleTrim';
import {applyEditNoteCommand,isEditNoteCommand,type EditNoteCommand} from './editNotes';
import {mainVideoClips,relocateEditNote,relocateEditNotes,type TimelineShift} from './editNoteRelocation';

export type MaterialFolderChange={name?:string;parentId?:string|null;expectedName?:string;expectedParentId?:string|null};
export type SequenceCommand =
  | AdoptLegacyCutHistoryCommand
  | AdoptSourceGapCommand
  | EditNoteCommand
  | ResizeCutBoundaryCommand
  | {type:'fill-cut-captions';templateClipId:string}
  | CaptionCommand
  | RestoreCutCommand
  | InsertOwnCommand
  | NativeSpeedCommand
  | SetMediaDirection
  | SetMediaRamp
  | {type:'upgrade-native-speed'}
  | RegisterNativeSpeedCommand
  | {type:'set-scene-fades';targets:SceneFadeTarget[];change:SceneFadeChange}
  | { type: 'batch'; commands: SequenceCommand[] }
  | { type: 'apply-silence-cut'; ranges: SilenceRange[] }
  | { type: 'set-script'; script: ScriptDocument | null }
  | { type: 'set-ducking'; patch: Partial<SequenceDocument['ducking']> }
  | { type: 'set-transcript'; transcript:SourceTranscript; before:SourceTranscript|null; assetFingerprint:string }
  | { type: 'ripple-delete'; startFrame: number; endFrame: number; preserveTrackIds?: string[] }
  | { type: 'trim-visible-tail-gap'; endFrame: number }
  | { type:'reorder-ranges'; ranges:Array<{startFrame:number;endFrame:number}> }
  | { type: 'create-camera-group';groupId:string;videoIds:string[];audioId:string|null }
  | { type: 'switch-camera-angle';groupId:string;angle:number;frame:number }
  | { type: 'split'; clipIds: string[]; frame: number; linked?: boolean }
  | { type: 'delete'; clipIds: string[]; linked?: boolean }
  | { type: 'move'; clipIds: string[]; deltaFrames: number; trackId?: string; linked?: boolean }
  | TrimCommand
  | { type: 'unlink'; clipIds: string[] }
  | { type: 'add-track'; track: SequenceTrack; index?: number }
  | { type: 'remove-track'; trackId: string }
  | { type: 'set-main-tracks'; main: NonNullable<SequenceDocument['main']> }
  | { type: 'set-sequence-format'; fps: Rational; width: number; height: number }
  | { type: 'insert'; clips: SequenceClip[] }
  | { type: 'register-assets'; assets: SequenceAsset[] }
  | ({ type: 'set-material-folder'; folderId: string } & MaterialFolderChange)
  | { type: 'move-material-to-folder'; assetId: string; folderId: string | null }
  | { type: 'set-track-mix'; trackId:string; mix:AudioTrackMix }
  | { type: 'set-track-enabled'; trackId: string; enabled: boolean }
  | { type: 'rename-track'; trackId: string; name: string }
  | { type: 'move-track'; trackId: string; index: number }
  | { type: 'update-clip'; clipId: string; patch: Pick<Partial<SequenceClip>, 'name' | 'visual' | 'content' | 'enabled'> & {labelColor?: SequenceClip['labelColor'] | null; editGroupId?: string | null} }
  | { type: 'update-clip-attributes'; updates: ClipAttributeUpdate[]; intent?: 'gain' | 'reset' }
  // カットで退避したクリップ（cutArchive.entries[].clips）の名前と中身だけを書き換える。HTTP では受けず、swap-usage-content の部品として使う。
  | { type: 'update-archived-clip'; entryId: string; clipId: string; patch: UsageSwapPatch }
  // 使用箇所（live と退避）をまとめて書き換える。update-clip・update-archived-clip を順に当てたのと同じ結果で、送信の予算は1件（素材の試し差し替えの採用）。
  | { type: 'swap-usage-content'; live: Array<{ clipId: string; patch: UsageSwapPatch }>; archived: Array<{ entryId: string; clipId: string; patch: UsageSwapPatch }> }
  | { type: 'replace-audio-source'; trackId: string; fromAssetId: string; toAssetId: string }
  | { type: 'replace-text-style-asset'; fromAssetId: string; toAssetId: string }
  | { type: 'remove-asset'; assetId: string }
  | { type: 'set-transition'; joinKey: string; transition: Omit<SequenceTransition, 'id'> | null }
  // 保存したスタイルを選んだトラックの自由テロップへ当てる。葉 1 件で 1 回の取り消し（字幕 300 行でも 50 葉の予算に当たらない）。
  /** clipIds は一覧で当てる側にあった字幕、includeHandAdjusted は利用者が選んで足した「手で直してある」字幕。 */
  | { type: 'restyle-captions'; clipIds: string[]; includeHandAdjusted?: string[]; style: ApprovedCaptionStyle }
  | { type: 'apply-text-style-all'; assetId: string; styleId: number; trackId?: string; clearUnsupportedAnimations?: boolean }
  | { type: 'set-text-style-hidden'; assetId: string; hidden: number[] };

export type ClipAttributeUpdate = { clipId: string } & (
  { visual: NonNullable<SequenceClip['visual']> } | { gainDb: number }
);

interface Slice { from: number; to: number; start: number; trackId?: string }
interface Fragment { original: SequenceClip; slice: Slice; clip: SequenceClip }

function range(from: number, to: number): void {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) {
    throw new SequenceError('INVALID_RANGE', '編集する範囲が不正です');
  }
}
function overlaps(a: number, b: number, c: number, d: number): boolean { return a < d && c < b; }
/** 映像の転換を描くのは映像だけ。音声の転換は音量を混ぜる経路が扱う。 */
function assertTransitionMedia(out: SequenceClip, incoming: SequenceClip | undefined, target: string): void {
  const kind = out.content.kind;
  if ((kind === 'video' || kind === 'audio') && (!incoming || incoming.content.kind === kind)) return;
  throw new SequenceError('INVALID_RANGE', '画面の転換は映像クリップにだけ使えます。画像や調整レイヤーには使えません', [target]);
}
/** update-archived-clip の本体（swap-usage-content と共有）。`next` は呼び出し側が複製済みの文書。 */
function writeArchivedClip(next: SequenceDocument, entryId: string, clipId: string, patch: UsageSwapPatch): void {
  const clip = next.cutArchive?.entries.find(e => e.id === entryId)?.clips.find(c => c.id === clipId);
  if (!clip) throw new SequenceError('MISSING_TARGET', '対象の退避クリップが見つかりません', [entryId, clipId]);
  // 戻すときの速度・旧形式の照合は退避した中身に依存する。live の update-clip が専用コマンドへ回すのと同じく、ここでは書き換えない。
  if (clip.speed || clip.insertOwnSpeed || clip.legacyAudioContinuity || clip.legacyCaptionContinuity || clip.legacyMainRole)
    throw new SequenceError('INVALID_DOCUMENT', '速度や旧形式の記録がある退避クリップは書き換えられません', [clipId]);
  // Explicit keys only: IDs, time and every other saved field stay as archived. The result is checked by validateCutArchive.
  if (patch.name !== undefined) clip.name = patch.name;
  clip.content = structuredClone(patch.content);
}
/** 外したトラックを指すメインの記録は残さない（映像なら記録ごと、原音ならその項目だけ）。トラックを消す全経路で共有する。 */
function releaseMainTracks(next: SequenceDocument, removed: ReadonlySet<string>): void {
  if(next.main&&removed.has(next.main.videoTrackId))delete next.main;
  else if(next.main?.audioTrackId!==undefined&&removed.has(next.main.audioTrackId))delete next.main.audioTrackId;
}
function allocator(document: SequenceDocument): (prefix: string) => string {
  const ownershipIds=ownershipIdsInUse(document);
  const used = new Set([
    ...archiveReservedIds(document),
    ...speedReservedIds(document),
    ...document.clips.flatMap(c => [c.id, c.linkGroupId, c.continuationGroupId]),
    ...document.tracks.map(t => t.id), ...document.assets.map(a => a.id), ...document.transitions.map(t => t.id),
  ]);
  let counter = 0;
  return prefix => {
    let id: string;
    do { id = `${prefix}-${++counter}`; } while (used.has(id)||ownershipIds?.has(id));
    used.add(id);
    ownershipIds?.issueMaterial(id);
    return id;
  };
}
function targets(document: SequenceDocument, ids: string[], linked: boolean): Set<string> {
  const result = new Set(ids);
  const links = new Set<string>();
  for (const id of result) {
    const clip = document.clips.find(c => c.id === id);
    if (!clip) throw new SequenceError('MISSING_TARGET', '対象のクリップが見つかりません', [id]);
    if (linked && clip.linkGroupId) links.add(clip.linkGroupId);
  }
  if (linked) for (const clip of document.clips) {
    if (clip.linkGroupId && links.has(clip.linkGroupId)) result.add(clip.id);
  }
  return result;
}

/** Rebuilds all fragments and references as one candidate; never mutates the input. */
function rebuild(
  document: SequenceDocument,
  recipes: Map<string, Slice[]>,
  transitionShift: (frame: number,trackId?:string) => number = frame => frame,
  speedSplit=false,
  speedTrim=false,
  structure?:{sequenceEndFrame?:number;grow?:boolean},
  preserveTrackIds:readonly string[]=[],
): SequenceDocument {
  const fresh = allocator(document);
  const fragments = new Map<string, Fragment[]>();
  const linkPieces = new Map<string, string>();
  const preserved=new Set(preserveTrackIds);
  const make = (original: SequenceClip, slice: Slice): Fragment => {
    const clip = structuredClone(original);
    clip.startFrame = slice.start;
    clip.durationFrames = slice.to - slice.from;
    clip.trackId = slice.trackId ?? original.trackId;
    clip.clock.offset = effectFrameAt(original, slice.from);
    if (clip.visual?.keyframeClock && original.visual?.keyframeClock) {
      clip.visual.keyframeClock.offset = addTime(original.visual.keyframeClock.offset,
        multiplyTime(rational(slice.from - original.startFrame), original.visual.keyframeClock.rate));
    }
    if (isMediaContent(clip.content)) {
      if (clip.content.rateRamp) {
        const interval=mediaSourceRange(original,slice.from,slice.to,document.fps);
        const offset=isReverseMedia(original)?clipEnd(original)-slice.to:slice.from-original.startFrame;
        clip.content.sourceIn=interval.start;
        clip.content.rate=divideTime(multiplyTime(subtractTime(interval.end,interval.start),document.fps),rational(clip.durationFrames));
        clip.content.rateRamp.offsetFrames+=offset;
      } else clip.content.sourceIn = isReverseMedia(original)
        ? mediaSourceBoundaryAt(original, slice.to, document.fps)
        : sourceTimeAt(original, slice.from, document.fps);
    }
    rebindInsertOwnFragment(document,original,clip,slice.from,slice.to);
    return { original, slice, clip };
  };
  // 第3弾: recipe の無い（触っていない）クリップは複製せず同じオブジェクトを使う。後段で書き換えが起き得る条件
  // （source 追従の字幕・速度や固定挿入の記録を持つクリップ・文書に速度や固定挿入の記録がある）では従来どおり複製する。
  // 入力を書き換えない約束はそのまま（共有したクリップは誰も書き換えない。commands.identity.test.ts が入力の不変を確かめる）。
  const shareable = !document.speed && !document.insertOwnSpeed, shared = new Set<SequenceClip>();
  for (const original of document.clips) {
    if(preserved.has(original.trackId)){
      // Identity fragments participate in reference lookup, never in rewriting.
      fragments.set(original.id,[{original,slice:{from:original.startFrame,to:clipEnd(original),start:original.startFrame},clip:structuredClone(original)}]);
      continue;
    }
    const recipe = recipes.get(original.id);
    // source 追従の字幕は、追従先（provider）も触っていない時だけ共有できる（追従先が割れる・消えると下で作り直す）。
    const providerUntouched = original.anchor?.kind !== 'source' || recipes.get(original.anchor.clipOccurrenceId) === undefined;
    if (recipe === undefined && shareable && providerUntouched && !original.speed && !original.insertOwnSpeed) {
      shared.add(original);
      fragments.set(original.id, [{ original, slice: { from: original.startFrame, to: clipEnd(original), start: original.startFrame }, clip: original }]);
      continue;
    }
    const slices = recipe ?? [{ from: original.startFrame, to: clipEnd(original), start: original.startFrame }];
    fragments.set(original.id, slices.filter(s => s.from < s.to).map(s => make(original, s)));
  }
  // A split of a source occurrence also splits any caption straddling that boundary.
  // A deleted source detaches remaining captions; global ripple has already removed its selected text.
  for (const original of document.clips) {
    if (original.anchor?.kind !== 'source' || shared.has(original) || preserved.has(original.trackId)) continue;
    const providers = fragments.get(original.anchor.clipOccurrenceId)!;
    const own = fragments.get(original.id)!;
    if (providers.length === 0) {
      for (const part of own) part.clip.anchor = { kind: 'timeline' };
      continue;
    }
    const pieces: Fragment[] = [];
    for (const part of own) for (const provider of providers) {
      const from = Math.max(part.slice.from, provider.slice.from);
      const to = Math.min(part.slice.to, provider.slice.to);
      if (from >= to) continue;
      // Source-following captions move with the occurrence, including after unlinking video/audio.
      pieces.push(make(original, { from, to, start: provider.clip.startFrame + from - provider.slice.from }));
    }
    fragments.set(original.id, pieces);
  }
  let activeGroups:Set<string>|undefined;
  for (const parts of fragments.values()) {
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!;
      if(preserved.has(part.original.trackId))continue;
      if (index > 0) part.clip.id = fresh('clip');
      if (parts.length > 1) {
        part.clip.continuationGroupId = part.original.continuationGroupId ?? part.original.id;
        const group=part.clip.editGroupId;
        if(group&&!(activeGroups??=activeEditGroupIds(document.clips)).has(group))delete part.clip.editGroupId;
      }
      if (index > 0 && part.original.linkGroupId) {
        const key = `${part.original.linkGroupId}:${part.slice.from}`;
        let link = linkPieces.get(key);
        if (!link) { link = fresh('link'); linkPieces.set(key, link); }
        part.clip.linkGroupId = link;
      }
    }
  }
  for (const parts of fragments.values()) for (const part of parts) {
    const anchor = part.clip.anchor;
    // 共有したクリップは書き換えない（追従先も触っていないので対応は元のまま正しい）。
    if (anchor?.kind !== 'source' || shared.has(part.clip) || preserved.has(part.original.trackId)) continue;
    const provider = fragments.get(anchor.clipOccurrenceId)!.find(p => p.slice.from <= part.slice.from && p.slice.to >= part.slice.to);
    if (!provider) throw new SequenceError('BROKEN_REFERENCE', '字幕の分割先が見つかりません', [part.clip.id]);
    anchor.clipOccurrenceId = provider.clip.id;
    anchor.sourceStart = sourceTimeAt(provider.clip, part.clip.startFrame, document.fps);
    anchor.sourceEnd = sourceTimeAt(provider.clip, clipEnd(part.clip), document.fps);
  }
  // 第3弾: 文書全体の複製（実案件 3 MB で約 20 ms）をやめ、後段が書き換える部分（cutArchive・speed・insertOwnSpeed・main）だけ複製する。
  // transcripts・assets・tracks などは入力と同じ参照のまま返す（結果側の差分検証と、画面側の再利用の前提）。
  const next: SequenceDocument = { ...document,
    ...(document.cutArchive ? { cutArchive: structuredClone(document.cutArchive) } : {}),
    ...(document.speed ? { speed: structuredClone(document.speed) } : {}),
    ...(document.insertOwnSpeed ? { insertOwnSpeed: structuredClone(document.insertOwnSpeed) } : {}),
    ...(document.main ? { main: { ...document.main } } : {}) };
  next.clips = [...fragments.values()].flatMap(parts => parts.map(p => p.clip));
  rebindCutArchiveFragments(document,next,fragments);
  rememberTimingFragments(next,fragments,preserveTrackIds);
  next.transitions = document.transitions.flatMap(transition => {
    if(preserved.has(transition.trackId))return [structuredClone(transition)];
    const start = transition.startFrame, end = start + transition.durationFrames;
    const outParts = fragments.get(transition.outClipId)!;
    const inParts = transition.inClipId ? fragments.get(transition.inClipId)! : undefined;
    if (!outParts.length || (inParts && !inParts.length)) return [];
    const out = outParts.find(p => p.slice.from <= start && p.slice.to >= end);
    const incoming = inParts?.find(p => p.slice.from <= start && p.slice.to >= end);
    if (!out || (inParts && !incoming)) throw new SequenceError('TRANSITION_INTERSECTION', '転換を含む範囲は先に転換を解除してください', [transition.id]);
    if (out.clip.id !== transition.outClipId || incoming?.clip.id !== transition.inClipId)
      assertTransitionMedia(out.clip, incoming?.clip, transition.id);
    // 境界情報（joinKey / joinFrame）も一緒に作り直す。片方だけ動かすと、解除が
    // 削除前の境界まで前クリップを延ばす（鍵は sceneFadeTargetKey と同じ生成関数を使う）。
    const rejoined = transition.joinKey !== undefined && transition.joinFrame !== undefined && incoming
      ? { joinKey: transitionJoinKey(transition.trackId, out.clip.id, incoming.clip.id),
          joinFrame: transitionShift(transition.joinFrame, transition.trackId) }
      : {};
    // R3-M4: 解除時（set-transition の null 側）は `join<=out.startFrame || join>=clipEnd(incoming)`
    // を検算して拒否する。書き込み側（ここ）に対になる検査が無いと、before===0 の重なりで
    // 流出クリップの頭を ripple-delete したときに joinFrame が out.startFrame まで縮み、
    // 以後その転換を一切解除できない書類を作れてしまう。同じ不等式で先に断る。
    if (rejoined.joinFrame !== undefined
      && (rejoined.joinFrame <= out.clip.startFrame || rejoined.joinFrame >= clipEnd(incoming!.clip)))
      throw new SequenceError('TRANSITION_INTERSECTION', '転換を含む範囲は先に転換を解除してください', [transition.id]);
    return [{ ...transition, startFrame: transitionShift(start,transition.trackId), outClipId: out.clip.id,
      ...(incoming ? { inClipId: incoming.clip.id } : {}), ...rejoined }];
  });
  const remember=(result:SequenceDocument)=>rememberOwnershipFragments(result,fragments);
  if(structure){if(structure.sequenceEndFrame!==undefined)next.sequenceEndFrame=structure.sequenceEndFrame;if(structure.grow)next.sequenceEndFrame=Math.max(document.sequenceEndFrame,...next.clips.filter(c=>recipes.has(c.id)).map(clipEnd));return remember(rebindSpeedStructure(document,next,fragments,fresh,preserveTrackIds));}
  if(speedTrim){next.sequenceEndFrame=Math.max(document.sequenceEndFrame,...next.clips.filter(c=>recipes.has(c.id)).map(clipEnd));return remember(rebindSpeedTrim(document,next,fragments,fresh));}
  if(speedSplit)return remember(rebindSpeedSplit(document,next,fragments,fresh));
  // Ordinary timeline-caption trim still advances its explicit detached clock.
  if(document.speed?.version===2)for(const old of captionLedgers(document)){
    const ledger=captionLedgers(next).find(l=>l.captionId===old.captionId);if(ledger)rebindCaptionContinuations(ledger,old,fragments);
  }
  return remember(next);
}

/**
 * 「詰める」の唯一の実装。`case 'ripple-delete'` と `trim`(ripple) の close が同じものを呼ぶ。
 * `base` は速度昇格後の入力文書（呼び出し側は以後これを `document` として扱う）。
 * `as` は「この操作と同じ意味の ripple-delete コマンド」。後処理（rebindInsertOwnCompletion）が
 * `command.type` で分岐する（insertOwnSpeed.ts）ため、close もこれを渡して同じ枝を通す。
 * 範囲と尺は従来どおり先に検査し、scope の形と実在段を no-op より前に検査する。
 */
function rippleDeleteRange(document: SequenceDocument, start: number, end: number,preserveTrackIds?:string[]):
  {base: SequenceDocument; next: SequenceDocument; as: Extract<SequenceCommand,{type:'ripple-delete'}>; plan?:RippleScopePlan} {
  const as = { type: 'ripple-delete' as const, startFrame: start, endFrame: end,...(preserveTrackIds?{preserveTrackIds}:{}) };
  range(start, end);
  if (end > document.sequenceEndFrame) throw new SequenceError('INVALID_RANGE', '選択範囲がシーケンスの終端を越えています');
  // Without a protected-track plan the scope is legacy and unused: do not compute it.
  const scope=preserveTrackIds===undefined?undefined:planRippleScope(document,preserveTrackIds,{kind:'delete',startFrame:start,endFrame:end});
  const plan=scope?.mode==='scoped'?scope:undefined,preserved=new Set(plan?.preserveTrackIds);
  if (start === end || plan&&!plan.hasEffect) return { base: document, next: document, as,plan };
  if(plan?.conflicts.length)throw new SequenceError('PROTECTED_DEPENDENCY','時間編集しない段の参照を維持できません',[...new Set(plan.conflicts.flatMap(c=>c.targets))]);
  const reversed = document.clips.filter(clip => !preserved.has(clip.trackId) && hasMappedMedia(clip) && overlaps(start, end, clip.startFrame, clipEnd(clip)));
  if (reversed.length) throw new SequenceError('INVALID_RANGE', '逆再生・途中の速度変更を含む範囲は詰めて削除できません。分割して削除してください', reversed.map(clip => clip.id));
  const blocked = document.transitions.filter(t => !preserved.has(t.trackId)&&overlaps(start, end, t.startFrame, t.startFrame + t.durationFrames));
  if (blocked.length) throw new SequenceError('TRANSITION_INTERSECTION', '転換を含む範囲は先に転換を解除してください', blocked.map(t => t.id));
  const fades = document.clips.filter(c => !preserved.has(c.trackId)&&c.content.kind === 'scene-fade' && overlaps(start, end, c.startFrame, clipEnd(c)));
  if (fades.length) throw new SequenceError('TRANSITION_INTERSECTION', '場面フェードを含む範囲は先にフェードを解除してください', fades.map(c => c.id));
  const recipes = new Map<string, Slice[]>();
  if(plan)for(const edit of plan.clipEdits)recipes.set(edit.clipId,edit.slices);
  else for (const clip of document.clips) {
    const slices: Slice[] = [];
    const before = Math.min(clipEnd(clip), start);
    if (clip.startFrame < before) slices.push({ from: clip.startFrame, to: before, start: clip.startFrame });
    const after = Math.max(clip.startFrame, end);
    if (after < clipEnd(clip)) slices.push({ from: after, to: clipEnd(clip), start: after - (end - start) });
    recipes.set(clip.id, slices);
  }
  const base = document.speed ? upgradeNativeSpeedMetadata(document) : document;
  if(plan&&document.speed?.version===1){
    try{assertRippleScopePreserved(document,base,plan);}catch(error){
      if(error instanceof SequenceError&&error.code==='PROTECTED_DEPENDENCY')throw new SequenceError('PROTECTED_DEPENDENCY','旧速度の自動昇格で時間編集しない段の保存基準が変わります。先に速度を明示昇格してください',error.targets);
      throw error;
    }
  }
  let next = rebuild(base, recipes, (frame,trackId) => plan&&trackId?plan.mapFrame(trackId,frame):frame >= end ? frame - (end - start) : frame, false, false,
    base.speed ? { sequenceEndFrame: base.sequenceEndFrame - (end - start) } : undefined,plan?.preserveTrackIds);
  if (!base.speed) next.sequenceEndFrame -= end - start;
  next = archiveRippleCut(base, next, start, end, { rebuild, fresh: allocator, validate: validateSequenceDocument },plan?{trackIds:plan.editableTrackIds}:undefined);
  return { base, next, as,plan };
}

/**
 * ある時刻以降を右へずらす recipes を積む（§5）。`skip` は既に recipe を持つクリップ。
 * ripple-delete と対称に、境界をまたぐクリップは `at` で 2 片へ切って後半だけ動かす（P1-4）。
 * 2 片は rebuild:161 が `continuationGroupId` を共有させる（split と同じ）。
 * **速度案件の扱いは呼び出し側の責務**: ここは §5 の `upgradeNativeSpeedMetadata` →
 * `rebuild(…,{sequenceEndFrame})` 経路も `sequenceEndFrame += delta` も持たない。join は §4-6 が
 * `document.speed` を除くので足りるが、T4 の単独 push は呼び出し側で足すこと。
 */
function pushRecipes(document: SequenceDocument, recipes: Map<string, Slice[]>, at: number, delta: number, skip: Set<string>,scope?:RippleScopePlan): void {
  if(scope){for(const edit of scope.clipEdits)if(!skip.has(edit.clipId))recipes.set(edit.clipId,edit.slices);return;}
  for (const clip of document.clips) {
    if (skip.has(clip.id)) continue;
    if (clip.startFrame >= at) { recipes.set(clip.id, [{ from: clip.startFrame, to: clipEnd(clip), start: clip.startFrame + delta }]); continue; }
    if (at < clipEnd(clip)) recipes.set(clip.id, [
      { from: clip.startFrame, to: at, start: clip.startFrame },
      { from: at, to: clipEnd(clip), start: at + delta },
    ]);
  }
}

/** Read-only current insertion length; range remains in the saved band's frame unit. */
/** The light preview of stage 3c: the restored length only, without a trial
 * restore. The cut list uses it for a band without a track scope, also on a
 * format 3 document (the archived graph replaces the completion record). */
export function previewCutRestorationLength(document:SequenceDocument,entryId:string,range?:RestoreCutCommand['range']):{durationFrames:number}{
  validateSequenceDocument(document);
  return previewArchivedCut(document,entryId,range,{rebuild,fresh:allocator,validate:validateSequenceDocument});
}
export function previewCutRestoration(document:SequenceDocument,entryId:string,range?:RestoreCutCommand['range'],atFrame?:number):{durationFrames:number}{
  validateSequenceDocument(document);
  const tools={rebuild,fresh:allocator,validate:validateSequenceDocument};
  const entry=document.cutArchive?.entries.find(e=>e.id===entryId);
  // A band with neither a completion record nor a track scope keeps the light
  // preview of stage 3c: the restored length only, without a trial restore.
  if(!document.rippleCompletion&&!entry?.rippleScope)return previewArchivedCut(document,entryId,range,tools);
  return withOwnershipErrors(()=>withOwnershipIds(createDocumentOwnershipIds(document,true),()=>{
    const plan=previewArchivedCut(document,entryId,range,{rebuild,fresh:allocator,validate:validateSequenceDocument},atFrame);
    applySequenceCommandInternal(document,{type:'restore-cut',entryId,...(range?{range}:{}),...(atFrame===undefined?{}:{atFrame})});
    return plan;
  }));
}

/** Reuse the archive slicer for an explicit window, including source/effect anchors. */
export function extractSequenceWindow(document:SequenceDocument,start:number,end:number):SequenceDocument{
  validateSequenceDocument(document);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>document.sequenceEndFrame)throw new SequenceError('INVALID_RANGE','切り出す範囲がシーケンス外です');
  if(!document.rippleCompletion)return fragmentGraph(document,start,end,{rebuild,fresh:allocator,validate:validateSequenceDocument});
  return withOwnershipErrors(()=>withOwnershipCommandIds(document,()=>fragmentGraph(document,start,end,{rebuild,fresh:allocator,validate:validateSequenceDocument})));
}

/** A protected-track plan anywhere in the command (batch children included). */
function plansProtectedTracks(command: SequenceCommand): boolean {
  if (command.type === 'batch') return command.commands.some(plansProtectedTracks);
  if (command.type === 'ripple-delete' || command.type === 'trim') return command.preserveTrackIds !== undefined;
  return false;
}
/** Ordinary documents (no completion record) under ordinary commands keep the
 * pre-ownership path: no input validation, no ownership transaction. */
function usesRippleOwnership(document: SequenceDocument, command: SequenceCommand): boolean {
  if (document.rippleCompletion) return true;
  return plansProtectedTracks(command);
}

/** A command increments the edit revision only when canonical content actually changes. */
export function applySequenceCommand(document: SequenceDocument, command: SequenceCommand): SequenceDocument {
  if (!usesRippleOwnership(document, command)) return applySequenceCommandInternal(document, command);
  validateSequenceDocument(document);
  return withOwnershipErrors(()=>withOwnershipCommandIds(document,()=>applySequenceCommandInternal(document,command)));
}

export interface AppliedSequenceCommand { document: SequenceDocument; /** 結果の内容バイト（revision を除く正規化 JSON）。変更が無ければ入力のもの。 */ content: string }
/** applySequenceCommand と同じ結果に、結果の内容バイトを添えて返す。入力の内容バイトが既知（session が覚えている）なら受け取り、
 *  入力側の正規化・文字列化を省く。無変更や silence-cut の経路で内容が未算出なら、ここで 1 回だけ算出する。 */
export function applySequenceCommandDetailed(document: SequenceDocument, command: SequenceCommand, knownContent?: string): AppliedSequenceCommand {
  const out: {content?: string} = {};
  let next: SequenceDocument;
  if (!usesRippleOwnership(document, command)) next = applySequenceCommandInternal(document, command, false, knownContent, out);
  else {
    validateSequenceDocument(document);
    next = withOwnershipErrors(()=>withOwnershipCommandIds(document,()=>applySequenceCommandInternal(document, command, false, knownContent, out)));
  }
  const content = out.content ?? (next === document && knownContent !== undefined ? knownContent : sequenceContentBytes(next));
  return { document: next, content };
}

/** Isolated preview/dry-run. Never calls a session; yields to cancellation between bounded groups. */
export async function previewSilenceCuts(document:SequenceDocument,ranges:SilenceRange[],checkpoint:()=>Promise<void>):Promise<SequenceDocument>{
  validateSequenceDocument(document);validateSilenceRanges(ranges,document.sequenceEndFrame);
  if(!ranges.length)return document;
  // Silence cuts carry no protected-track plan: only an existing record needs ownership IDs.
  const ids=document.rippleCompletion?createDocumentOwnershipIds(document,true):undefined;
  let next=document;
  for(let i=ranges.length-1;i>=0;i--){
    const range:Extract<SequenceCommand,{type:'ripple-delete'}>={type:'ripple-delete',...ranges[i]!};
    const current=next;
    next=ids?withOwnershipErrors(()=>withOwnershipIds(ids,()=>applySequenceCommandInternal(current,range,true))):applySequenceCommandInternal(current,range,true);
    if(i%8===0)await checkpoint();
  }
  next={...next,revision:document.revision+1};validateSequenceDocument(next);return next;
}

/** 完成の時刻を at から後ろで delta だけ動かす（挿入・押し出し）。 */
const shiftFrom=(at:number,delta:number)=>(frame:number)=>frame<at?frame:frame+delta;
/** 完成の時刻をずらす速度の命令（projectNativeSpeedMedia で尺を作り直すもの）。登録・昇格・固定挿入の速度は完成の時刻をずらさない。 */
const TIMING_SPEED_COMMANDS:readonly string[]=['set-native-global-speed','set-native-main-speed','reset-native-main-speed'];
/**
 * 命令による完成の時刻のずれ（指示点の付け替え用。設計: 結び付けの無い指示は、時刻をずらす命令の時だけ動かす）。
 * 詰める削除（ripple-delete・詰めるトリム・無音カットの子）は [start, end) を start へ詰め、カットを戻す restore-cut は戻した位置から後ろを
 * 伸びた尺だけ動かす（復元先は restore-cut と同じく atFrame、無ければ保存した境目）。詰めるトリムの押し出し・並べ替えは命令の中で
 * 決まった対応（declared）。速度の変更は 'content'（中身の動きから測る）。ほかの命令は undefined（ずらさない）。
 */
function timelineShift(before:SequenceDocument,command:SequenceCommand,effect:SequenceCommand,after:SequenceDocument,declared?:TimelineShift):TimelineShift|undefined{
  if(declared)return declared;
  if(effect.type==='ripple-delete'){const {startFrame:start,endFrame:end}=effect;return frame=>frame<start?frame:frame<end?start:frame-(end-start);}
  if(TIMING_SPEED_COMMANDS.includes(command.type))return 'content';
  if(command.type!=='restore-cut')return declared;
  const entry=before.cutArchive?.entries.find(e=>e.id===command.entryId);
  const at=command.atFrame??(entry?resolveCutBoundary(before,entry).frame:null),delta=after.sequenceEndFrame-before.sequenceEndFrame;
  return at===null||delta<=0?undefined:shiftFrom(at,delta);
}

/** Only the validated, nonempty ripple children of one silence transaction defer full validation. */
function applySequenceCommandInternal(document: SequenceDocument, command: SequenceCommand, silenceChild=false, knownContent?: string, out?: {content?: string}): SequenceDocument {
  if(command.type==='apply-silence-cut'){
    validateSequenceDocument(document);
    validateSilenceRanges(command.ranges,document.sequenceEndFrame);
    if(!command.ranges.length)return document;
    let result=document;
    for(let i=command.ranges.length-1;i>=0;i--)result=applySequenceCommandInternal(result,{type:'ripple-delete',...command.ranges[i]!},true);
    result={...result,revision:document.revision+1};
    validateSequenceDocument(result, document);
    return result;
  }
  if(isEditNoteCommand(command)){
    // 指示は描画の中身ではない。クリップの付け替え・速度の後処理を通さず、検証して版だけを進める（設計: 文書の通常の編集の命令）。
    validateSequenceDocument(document);
    let changed=applyEditNoteCommand(document,command);
    if(changed===document)return document;
    // 足した指示も付け替えと同じ判定で状態を決める（同じ使用箇所が同じ場面を 2 度映す所なら最初から ambiguous。次の命令で版が進まない）。
    if(command.type==='add-edit-note'){const old=new Set((document.editNotes??[]).map(note=>note.id));changed={...changed,editNotes:changed.editNotes!.map(note=>old.has(note.id)?note:relocateEditNote(changed,changed,note))};}
    const next={...updateRippleCompletion(document,command,undefined,changed),revision:document.revision+1};
    validateSequenceDocument(next, document);
    return next;
  }
  const input=document;
  if(isNativeSpeedCommandType(command.type))validateNativeSpeedCommand(command);
  // sequenceContentBytes validates as well as canonicalizing. Retain the input
  // bytes so no-op detection does not repeat the same full-document validation.
  // 入力の内容バイトを呼び手（session）が覚えていればそれを使い、文書ごとの正規化・文字列化を 1 回にする（第2弾）。
  const originalContent=silenceChild?null:knownContent??sequenceContentBytes(document);
  const recipes = new Map<string, Slice[]>();
  let next: SequenceDocument;
  // 後処理が見るコマンド。close は「操作前の文書に対する ripple-delete」そのものなので、
  // 後処理にも ripple-delete として見せる（rebindInsertOwnCompletion が type で分岐するため）。
  let effect: SequenceCommand = command;
  // 命令の中で決まった完成の時刻の対応（詰めるトリムの押し出し・並べ替え）。指示点の付け替えに渡す。
  let declared: TimelineShift | undefined;
  let completionPlan:RippleCompletionPlan|undefined;
  let restorePreserved:readonly string[]|undefined;
  let scopePlan:RippleScopePlan|undefined;
  // batch の最後の命令の結果とその内容バイト。後処理で文書が変わらなければ batch の結果の算出に使い回す。
  let batchContent: {document: SequenceDocument; content?: string} | undefined;
  switch (command.type) {
    case 'adopt-legacy-cut-history': next=adoptLegacyCutHistory(document,command,allocator(document));break;
    case 'adopt-source-gap': next=adoptSourceGap(document,command,allocator(document));break;
    case 'fill-cut-captions': next=fillCutCaptions(document,command.templateClipId,allocator(document));break;
    case 'split-caption':
    case 'merge-captions': next=applyCaptionCommand(document,command,allocator(document),(input,recipes)=>rebuild(input,recipes,frame=>frame,false,false,input.speed?{}:undefined));break;
    case 'register-native-insert-own-speed':
    case 'set-native-insert-own-speed':
    case 'rebase-native-insert-own-source':
    case 'rebase-native-insert-own-keyframe-clock': next=applyInsertOwnCommand(document,command);break;
    // HTTP and core share strict explicit-target validation; no automatic
    // main-role selection or legacy registration occurs here.
    case 'upgrade-native-speed-operations':
    case 'set-native-global-speed':
    case 'set-native-main-speed':
    case 'reset-native-main-speed': next=applyNativeSpeedCommand(document,command);break;
    case 'upgrade-native-speed': next=upgradeNativeSpeedMetadata(document);break;
    case 'register-native-speed': next=registerProvenCutRoles(document,registerNativeSpeedMetadata(document,command));break;
    case 'set-scene-fades': {
      const edited=editSceneFades(document,command.targets,command.change);
      // Scene-fade editing structurally shares unchanged clips. Subsequent speed
      // rebinding mutates their saved basis, so isolate it before that boundary.
      next=edited===document?document:structuredClone(edited);
      if(next!==document)releaseMainTracks(next,new Set(document.tracks.filter(t=>!next.tracks.some(n=>n.id===t.id)).map(t=>t.id)));
      break;
    }
    case 'set-transition': {
      const current = document.transitions.find(t => t.joinKey === command.joinKey);
      const wanted = command.transition;
      if (!current && !wanted) {
        if (!transitionJoins(document).some(j => j.joinKey === command.joinKey))
          throw new SequenceError('MISSING_TARGET', '対象のつなぎ目が見つかりません', [command.joinKey]);
        return document;
      }
      // A registered clip carries a saved placement basis (span/overlapBefore) that
      // this command cannot regenerate, so refuse instead of writing a document
      // whose speed basis no longer reproduces its own clips.
      if ([current?.outClipId, current?.inClipId, wanted?.outClipId, wanted?.inClipId]
        .some(id => id !== undefined && document.clips.find(c => c.id === id)?.speed !== undefined))
        throw new SequenceError('SPEED_REGISTERED', '速度を設定した案件では転換を付けられません。先に速度を全体へ戻してください', [command.joinKey]);
      next = structuredClone(document);
      // 1) 既にある重なりをほどく（保存してある元の境界へ戻す）。
      if (current) {
        const out = next.clips.find(c => c.id === current.outClipId), incoming = next.clips.find(c => c.id === current.inClipId);
        const join = current.joinFrame;
        // 記録した境界をそのまま信じない。構造編集でずれていたら、黙って古い境界へ戻すより拒否する。
        if (!out || !incoming || current.inClipId === undefined || join === undefined || !Number.isSafeInteger(join)
          || current.joinKey !== transitionJoinKey(current.trackId, current.outClipId, current.inClipId)
          || join < current.startFrame || join > current.startFrame + current.durationFrames
          || join <= out.startFrame || join < incoming.startFrame || join >= clipEnd(incoming))
          throw new SequenceError('INVALID_RANGE', '転換のつなぎ目の記録が編集内容と一致しません', [command.joinKey]);
        // A reversed clip plays its source backwards: its tail holds the low end of the source range
        // and its head the high end, so the borrowed overlap sits at the opposite source edge.
        const shrunk = clipEnd(out) - join;
        out.durationFrames = join - out.startFrame;
        if (isReverseMedia(out) && isMediaContent(out.content))
          out.content.sourceIn = addTime(out.content.sourceIn, multiplyTime(frameSeconds(shrunk, document.fps), out.content.rate));
        const grew = join - incoming.startFrame;
        incoming.startFrame = join; incoming.durationFrames -= grew;
        if ((incoming.content.kind === 'video' || incoming.content.kind === 'audio') && !isReverseMedia(incoming))
          incoming.content.sourceIn = sourceTimeAt(document.clips.find(c => c.id === current.inClipId)!, join, document.fps);
        incoming.clock.offset = effectFrameAt(document.clips.find(c => c.id === current.inClipId)!, join);
        incoming.clock.duration = multiplyTime(rational(incoming.durationFrames), incoming.clock.rate);
        out.clock.duration = multiplyTime(rational(out.durationFrames), out.clock.rate);
        next.transitions = next.transitions.filter(t => t.id !== current.id);
      }
      if (wanted) {
        // The join is read from the released document, never from the request.
        const join = transitionJoins(next).find(j => j.joinKey === command.joinKey);
        if (!join) {
          const out = next.clips.find(c => c.id === wanted.outClipId), incoming = next.clips.find(c => c.id === wanted.inClipId);
          if (out && incoming && out.trackId === wanted.trackId && incoming.trackId === wanted.trackId
            && command.joinKey === transitionJoinKey(wanted.trackId, out.id, incoming.id))
            assertTransitionMedia(out, incoming, command.joinKey);
          throw new SequenceError('MISSING_TARGET', '対象のつなぎ目が見つかりません', [command.joinKey]);
        }
        if (wanted.joinKey !== command.joinKey || wanted.joinFrame !== join.frame || wanted.trackId !== join.trackId
          || wanted.outClipId !== join.outClipId || wanted.inClipId !== join.inClipId)
          throw new SequenceError('INVALID_RANGE', '転換の内容が対象のつなぎ目と一致しません', [command.joinKey]);
        const frame = join.frame;
        // 2) 同じつなぎ目の単色フェードは排他。resolveSceneFade と同じ中点一致だけを外す。
        const removed = next.clips.filter(c => {
          if (c.content.kind !== 'scene-fade' || c.content.phase !== 'join') return false;
          try { return compareTime(sceneFadeEndpoint(c), rational(frame)) === 0; } catch { return false; }
        });
        if (removed.length) {
          const lanes = new Set(removed.map(c => c.trackId));
          next.clips = next.clips.filter(c => !removed.includes(c));
          // editSceneFades never keeps an empty colour lane; do not leave one behind.
          const empty = [...lanes].filter(id => !next.clips.some(c => c.trackId === id)
            && !document.clips.some(c => c.trackId === id && c.content.kind !== 'scene-fade'));
          next.tracks = next.tracks.filter(t => !empty.includes(t.id));
          releaseMainTracks(next, new Set(empty));
        }
        const out = next.clips.find(c => c.id === join.outClipId)!, incoming = next.clips.find(c => c.id === join.inClipId)!;
        const before = frame - wanted.startFrame, after = wanted.startFrame + wanted.durationFrames - frame;
        // The released incoming clip is the origin. Using the pre-release one would
        // shift its source by the overlap being replaced.
        const source = structuredClone(incoming);
        out.durationFrames += after;
        if (isReverseMedia(out) && isMediaContent(out.content))
          out.content.sourceIn = subtractTime(out.content.sourceIn, multiplyTime(frameSeconds(after, document.fps), out.content.rate));
        out.clock.duration = multiplyTime(rational(out.durationFrames), out.clock.rate);
        incoming.startFrame -= before; incoming.durationFrames += before;
        if ((incoming.content.kind === 'video' || incoming.content.kind === 'audio') && !isReverseMedia(incoming))
          incoming.content.sourceIn = sourceTimeAt(source, source.startFrame - before, document.fps);
        incoming.clock.offset = effectFrameAt(source, source.startFrame - before);
        incoming.clock.duration = multiplyTime(rational(incoming.durationFrames), incoming.clock.rate);
        next.transitions.push({ ...structuredClone(wanted), id: allocator(document)('transition') });
      }
      break;
    }
    case 'batch': {
      // 中の命令へ直前の内容バイトを渡す（第7弾）。入力は検証済み（batch の入力か、前の命令の結果の検証）なので、命令ごとの入力の正規化・全体検証を省く。
      next = document;
      let content: string | undefined = originalContent ?? undefined;
      for (const operation of command.commands) {
        const step: {content?: string} = {}, prior = next;
        next = applySequenceCommandInternal(next, operation, false, content, step);
        content = step.content ?? (next === prior ? content : undefined);
      }
      batchContent = {document: next, content};
      break;
    }
    case 'resize-cut-boundary': next=resizeCutBoundary(document,command,applySequenceCommand,allocator);break;
    case 'restore-cut': {
      // A band without rippleScope keeps the earlier note rule: timelineShift moves unbound notes by the completion growth.
      const scoped=input.cutArchive?.entries.find(e=>e.id===command.entryId)?.rippleScope!==undefined;
      next=restoreArchivedCut(document,command,{rebuild,fresh:allocator,validate:validateSequenceDocument},plan=>{completionPlan=plan.completion;restorePreserved=plan.preserveTrackIds;
        if(!scoped)return;
        const axis=mainVideoClips(input)[0]?.trackId??input.rippleCompletion?.reference.trackId;declared=frame=>plan.mapFrame(frame,axis);});
      break;
    }
    case 'reorder-ranges': {
      if(!Array.isArray(command.ranges)||!command.ranges.length||command.ranges.length>100000)throw new SequenceError('INVALID_RANGE','残す区間を指定してください');
      const ordered:Array<{startFrame:number;endFrame:number;destination:number}>=[];let duration=0;
      for(const item of command.ranges) {
        range(item.startFrame,item.endFrame);
        if(item.startFrame===item.endFrame||item.endFrame>document.sequenceEndFrame)throw new SequenceError('INVALID_RANGE','並べ替える区間がシーケンス外です');
        const prior=ordered.at(-1);
        if(prior&&prior.endFrame===item.startFrame)prior.endFrame=item.endFrame;
        else ordered.push({...item,destination:duration});
        duration+=item.endFrame-item.startFrame;
        if(!Number.isSafeInteger(duration))throw new SequenceError('INVALID_RANGE','並べ替え後の長さが大きすぎます');
      }
      const sorted=[...ordered].sort((a,b)=>a.startFrame-b.startFrame);
      if(sorted.some((item,index)=>index>0&&item.startFrame<sorted[index-1]!.endFrame))throw new SequenceError('INVALID_RANGE','同じ区間を重ねて採用できません');
      if(ordered.length===1&&ordered[0]!.startFrame===0&&ordered[0]!.endFrame===document.sequenceEndFrame)return document;
      for(const fade of document.clips.filter(clip=>clip.content.kind==='scene-fade')) {
        if(ordered.some(item=>overlaps(item.startFrame,item.endFrame,fade.startFrame,clipEnd(fade))&&(item.startFrame>fade.startFrame||item.endFrame<clipEnd(fade))))
          throw new SequenceError('TRANSITION_INTERSECTION','場面フェードの途中では区間を並べ替えられません',[fade.id]);
      }
      for(const clip of document.clips) {
        const slices:Slice[]=ordered.flatMap(item=>{
          const from=Math.max(clip.startFrame,item.startFrame),to=Math.min(clipEnd(clip),item.endFrame);
          return from<to?[{from,to,start:item.destination+from-item.startFrame}]:[];
        });
        // Preserve any intentionally hidden tail beyond the visible sequence end.
        const from=Math.max(clip.startFrame,document.sequenceEndFrame);
        if(from<clipEnd(clip))slices.push({from,to:clipEnd(clip),start:duration+from-document.sequenceEndFrame});
        recipes.set(clip.id,slices);
      }
      if(document.speed)document=upgradeNativeSpeedMetadata(document);
      next=rebuild(document,recipes,frame=>{
        const item=ordered.find(item=>item.startFrame<=frame&&frame<item.endFrame);
        return item?item.destination+frame-item.startFrame:frame;
      },false,false,document.speed?{sequenceEndFrame:duration}:undefined);
      for(const entry of next.cutArchive?.entries??[])if(!entry.boundary.references.length)entry.boundary.ambiguous=true;
      next.sequenceEndFrame=duration;
      // 指示点: 残した区間の中は行き先へ、残さなかった区間は前（元の並び）の残した区間の直後へ詰める（無ければ後ろの区間の頭）。
      declared=frame=>{
        const item=ordered.find(item=>item.startFrame<=frame&&frame<item.endFrame);if(item)return item.destination+frame-item.startFrame;
        const prior=sorted.filter(item=>item.endFrame<=frame).at(-1),later=sorted.find(item=>item.startFrame>frame);
        return prior?prior.destination+prior.endFrame-prior.startFrame:later?later.destination:frame;
      };
      break;
    }
    case 'trim-visible-tail-gap': {
      const { trailing, hasHidden } = sequenceEdgeGaps(document);
      if (!hasHidden || !trailing || trailing.startFrame !== command.endFrame || !canTrimHiddenTail(document)) {
        throw new SequenceError('INVALID_RANGE', '再生範囲外の素材や編集記録を保護するため、この余白は詰められません。');
      }
      if (edgeGapMovesNotes(document, 'trailing', trailing)) throw new SequenceError('INVALID_RANGE', EDGE_GAP_MARKER_NOTICE);
      next = { ...document, sequenceEndFrame: command.endFrame };
      break;
    }
    case 'ripple-delete': {
      const cut = rippleDeleteRange(document, command.startFrame, command.endFrame,command.preserveTrackIds);
      if (cut.next === document) return document;   // Empty range or an ineffective scope owns no revision/archive.
      completionPlan=cut.plan;
      scopePlan=cut.plan;
      if(cut.plan){const axis=mainVideoClips(input)[0]?.trackId??(input.rippleCompletion??seedRippleCompletion(input)).reference.trackId;
        declared=frame=>axis?cut.plan!.mapFrame(axis,frame):cut.plan!.mapCompletionFrame(undefined,frame);}
      document = cut.base; next = cut.next; break;
    }
    case 'create-camera-group':
      next=createCameraGroup(document,command.groupId,command.videoIds,command.audioId);
      break;
    case 'switch-camera-angle': {
      const parts=assertCameraCut(document,command.groupId,command.angle,command.frame);
      if(parts.every(clip=>(clip.enabled!==false)===(clip.cameraAngle!.number===command.angle)))return document;
      const split=applySequenceCommandInternal(document,{type:'split',frame:command.frame,clipIds:parts.map(clip=>clip.id),linked:false});
      const targets=assertCameraCut(split,command.groupId,command.angle,command.frame);
      const ids=new Set(targets.map(clip=>clip.id));
      next={...split,clips:split.clips.map(clip=>{
        if(!ids.has(clip.id))return clip;
        if(clip.cameraAngle!.number!==command.angle)return {...clip,enabled:false};
        const {enabled:_disabled,...rest}=clip;return rest;
      })};
      break;
    }
    case 'split': {
      range(command.frame, command.frame);
      const selected = targets(document, command.clipIds, command.linked !== false);
      const fade = document.clips.find(c => selected.has(c.id) && c.content.kind === 'scene-fade' && c.startFrame < command.frame && command.frame < clipEnd(c));
      if (fade) throw new SequenceError('TRANSITION_INTERSECTION', '場面フェードの途中では分割できません', [fade.id]);
      for (const t of document.transitions) {
        if ((selected.has(t.outClipId) || (t.inClipId && selected.has(t.inClipId)))
          && t.startFrame < command.frame && command.frame < t.startFrame + t.durationFrames) {
          throw new SequenceError('TRANSITION_INTERSECTION', '転換の途中では分割できません', [t.id]);
        }
      }
      for (const clip of document.clips) {
        if (!selected.has(clip.id) || command.frame <= clip.startFrame || command.frame >= clipEnd(clip)) continue;
        recipes.set(clip.id, [
          { from: clip.startFrame, to: command.frame, start: clip.startFrame },
          { from: command.frame, to: clipEnd(clip), start: command.frame },
        ]);
      }
      if(!recipes.size){next=document;break;}
      if(command.linked===false)document=detachInsertOwnLinks(document,selected);
      if(document.speed)document=upgradeNativeSpeedMetadata(document);
      const independent=document.speed&&(command.linked===false||document.clips.some(c=>selected.has(c.id)&&c.speed?.kind==='independent-audio'));
      next = independent?rebuild(document,recipes,frame=>frame,false,false,{}):rebuild(document, recipes,frame=>frame,true);
      break;
    }
    case 'delete': {
      for (const id of targets(document, command.clipIds, command.linked !== false)) recipes.set(id, []);
      if(command.linked===false)document=detachInsertOwnLinks(document,new Set(command.clipIds));
      if(!recipes.size)return document;
      if(document.speed)document=upgradeNativeSpeedMetadata(document);
      next = rebuild(document, recipes,frame=>frame,false,false,document.speed?{}:undefined);
      break;
    }
    case 'move': {
      if (!Number.isSafeInteger(command.deltaFrames)) throw new SequenceError('INVALID_RANGE', '移動量が不正です');
      const selected = targets(document, command.clipIds, command.linked !== false);
      for (const t of document.transitions) {
        if (selected.has(t.outClipId) || (t.inClipId && selected.has(t.inClipId))) {
          throw new SequenceError('TRANSITION_INTERSECTION', '転換があるクリップは先に転換を解除してください', [t.id]);
        }
      }
      for (const clip of document.clips) if (selected.has(clip.id)) {
        // Track reassignment applies to explicitly dragged clips, not their linked audio.
        recipes.set(clip.id, [{ from: clip.startFrame, to: clipEnd(clip), start: clip.startFrame + command.deltaFrames,
          ...(command.trackId && command.clipIds.includes(clip.id) ? { trackId: command.trackId } : {}) }]);
      }
      // 第3弾: 文書全体を複製せず、付け替えが要る字幕だけ新しいオブジェクトにする（他のクリップは rebuild が同じ参照で返す）。
      let movedSource: SequenceDocument = { ...document, clips: document.clips.map(clip =>
        selected.has(clip.id) && clip.anchor?.kind === 'source' && !selected.has(clip.anchor.clipOccurrenceId) ? { ...clip, anchor: { kind: 'timeline' as const } } : clip) };
      if(command.deltaFrames===0&&document.clips.every(c=>!selected.has(c.id)||((!command.trackId||c.trackId===command.trackId)&&!(c.anchor?.kind==='source'&&!selected.has(c.anchor.clipOccurrenceId)))))return document;
      if(command.linked===false)movedSource=detachInsertOwnLinks(movedSource,selected);
      next = rebuild(document.speed?upgradeNativeSpeedMetadata(movedSource):movedSource, recipes,frame=>frame,false,false,document.speed?{grow:true}:undefined);
      next.sequenceEndFrame = Math.max(document.sequenceEndFrame, ...next.clips.filter(c => selected.has(c.id)).map(clipEnd));
      break;
    }
    case 'trim': {
      if('preserveTrackIds' in command&&command.ripple!==true)throw new SequenceError('INVALID_RANGE','この操作には時間編集しない段を指定できません');
      range(command.frame, command.frame);
      // selected・original を計画より前に評価するのは、存在しない clipId を MISSING_TARGET のまま保つため。
      const selected = targets(document, [command.clipId], command.linked !== false);
      const original = document.clips.find(c => c.id === command.clipId)!;
      const plan: RippleTrimPlan = command.ripple ? rippleTrimPlan(document, command) : { kind: 'plain' };
      if (plan.kind === 'reject') throw new SequenceError(
        plan.reason === 'dependency' ? 'PROTECTED_DEPENDENCY' : plan.reason === 'transition' ? 'TRANSITION_INTERSECTION' : 'INVALID_RANGE',
        plan.reason === 'transition' ? '転換を含む範囲は先に転換を解除してください'
          : plan.reason === 'dependency' ? '時間編集しない段の参照を維持できません'
          : plan.reason === 'speed' ? '速度を登録したクリップと固定挿入は詰められません。「詰める」を切ると従来のトリムになります'
          : 'クリップには1フレーム以上必要です', plan.targets??[command.clipId]);
      // Scope and completion plans are read only with a protected-track plan or an existing record.
      const plansScope=command.preserveTrackIds!==undefined||input.rippleCompletion!==undefined;
      const trimScope=command.ripple&&plansScope?planRippleScope(document,command.preserveTrackIds,{kind:'delete',startFrame:0,endFrame:0}):undefined;
      const preserved=new Set(trimScope?.preserveTrackIds);
      for(const clip of document.clips)if(preserved.has(clip.trackId))selected.delete(clip.id);
      if(trimScope?.mode==='scoped')scopePlan=trimScope;
      if (plan.kind === 'close') {
        // 範囲操作なので linked:false は無関係（detachInsertOwnLinks は呼ばない）。
        const cut = rippleDeleteRange(document, plan.startFrame, plan.endFrame,command.preserveTrackIds);
        completionPlan=cut.plan;scopePlan=cut.plan;
        if(cut.plan){const axis=mainVideoClips(input)[0]?.trackId??(input.rippleCompletion??seedRippleCompletion(input)).reference.trackId;
          declared=frame=>axis?cut.plan!.mapFrame(axis,frame):cut.plan!.mapCompletionFrame(undefined,frame);}
        document = cut.base; next = cut.next; effect = cut.as; break;
      }
      if (plan.kind === 'join') {   // linked:false は rippleTrimPlan が先に落とす（裁定 8）
        // 設計 §6 は「rebuild の後に付け替える」と書くが、rebindCutArchiveFragments（cutArchive.ts:75）は
        // R の recipe が空なのを見て参照を落とし boundary.ambiguous=true にしてしまう。rebuild の
        // *前* に L へ寄せておくと、以後は L の断片として正しく追従する。字幕 anchor も同じ理由。
        let source = rebindClipReferences(document, plan.rightId, plan.leftId);
        if (plan.audio) source = rebindClipReferences(source, plan.audio.rightId, plan.audio.leftId);
        const pairs: Array<[string, string]> = [[plan.leftId, plan.rightId],
          ...(plan.audio ? [[plan.audio.leftId, plan.audio.rightId] as [string, string]] : [])];
        const extra = plan.push?.delta ?? 0;
        for (const [leftId, rightId] of pairs) {
          const left = source.clips.find(c => c.id === leftId), right = source.clips.find(c => c.id === rightId);
          if (!left || !right) throw new SequenceError('MISSING_TARGET', '対象のクリップが見つかりません', [leftId, rightId]);
          // 結合後さらに越えた分（extra）も L をそのまま伸ばす。§4-4 が R の source 連続を保証するので、
          // R の末尾から先は「R をさらに伸ばす」のと同じ意味になる。素材の残りが足りなければ
          // validateSequenceDocument が「クリップが素材の終端を越えています」で断る（文書・履歴は不変）。
          recipes.set(leftId, [{ from: left.startFrame, to: clipEnd(right) + extra, start: left.startFrame }]);
          recipes.set(rightId, []);
        }
        const joinScope=!plansScope?undefined:plan.push?planRippleScope(document,command.preserveTrackIds,{kind:'push',...plan.push}):trimScope!;
        if(joinScope?.mode==='scoped'){
          scopePlan=joinScope;
          if(joinScope.conflicts.length)throw new SequenceError('PROTECTED_DEPENDENCY','時間編集しない段の参照を維持できません',[...new Set(joinScope.conflicts.flatMap(c=>c.targets))]);
        }
        if (plan.push) { pushRecipes(source, recipes, plan.push.atFrame, plan.push.delta, new Set(pairs.flat()),scopePlan); declared = shiftFrom(plan.push.atFrame, plan.push.delta); }
        // Joining existing (possibly hidden) material is not a new ordinary end.
        // Only the extension beyond R contributes, independently of the strict floor shift.
        if(joinScope){
          completionPlan={...joinScope,hasEffect:true,explicitTrimContributions:true,restored:{tracks:extra>0?pairs.flatMap(([leftId,rightId])=>{
            const left=document.clips.find(c=>c.id===leftId)!,right=document.clips.find(c=>c.id===rightId)!;
            return left.insertOwnSpeed?[]:[{trackId:left.trackId,endFrame:clipEnd(right)+extra}];
          }):[]}};
          completionPlan.ownershipContributions=extra>0?pairs.flatMap(([leftId,rightId])=>document.clips.find(c=>c.id===leftId)!.insertOwnSpeed?[]:[{binding:{kind:'clip' as const,clipId:leftId},endFrame:clipEnd(document.clips.find(c=>c.id===rightId)!)+extra}]):[];
        }
        if(scopePlan){const axis=mainVideoClips(input)[0]?.trackId??(input.rippleCompletion??seedRippleCompletion(input)).reference.trackId;
          declared=frame=>axis?scopePlan!.mapFrame(axis,frame):scopePlan!.mapCompletionFrame(undefined,frame);}
        // §4-6 が join を document.speed===undefined に限る（losslessJoin の条件 6）ので、
        // rebuild の速度引数は渡さない。speed 案件の join を許すならここも同時に直すこと。
        next = rebuild(source, recipes, (frame,trackId) => scopePlan&&trackId?scopePlan.mapFrame(trackId,frame):plan.push && frame >= plan.push.atFrame ? frame + plan.push.delta : frame,false,false,undefined,scopePlan?.preserveTrackIds);
        for(const [leftId,rightId] of pairs)rememberOwnershipMerge(next,{binding:{kind:'clip',clipId:leftId},sources:[leftId,rightId].map(clipId=>{const clip=document.clips.find(c=>c.id===clipId)!;return {binding:{kind:'clip',clipId},sourceStart:rational(clip.startFrame),sourceEnd:rational(clipEnd(clip))};})});
        // 結合は尺を増やさない。増えるのは押し出した分だけ（§5。ripple-delete の対称形）。
        next.sequenceEndFrame = document.sequenceEndFrame + extra;
        break;
      }
      if (plan.kind === 'push') {
        // 範囲操作なので linked:false は無関係（detachInsertOwnLinks は呼ばない）。
        // 対象自身の延長 recipe だけは従来 trim と同じ選択規則に従う。
        const base = document.speed ? upgradeNativeSpeedMetadata(document) : document;
        if(scopePlan)assertRippleScopePreserved(document,base,scopePlan);
        const target = base.clips.find(c => c.id === command.clipId)!;
        const grow = command.frame - clipEnd(target);
        for (const clip of base.clips) if (selected.has(clip.id))
          recipes.set(clip.id, [{ from: clip.startFrame, to: clipEnd(clip) + grow, start: clip.startFrame }]);
        const pushScope=plansScope?planRippleScope(document,command.preserveTrackIds,{kind:'push',atFrame:plan.atFrame,delta:plan.delta}):undefined;
        if(pushScope?.mode==='scoped'){
          scopePlan=pushScope;
          if(pushScope.conflicts.length)throw new SequenceError('PROTECTED_DEPENDENCY','時間編集しない段の参照を維持できません',[...new Set(pushScope.conflicts.flatMap(c=>c.targets))]);
        }
        pushRecipes(base, recipes, plan.atFrame, plan.delta, selected,scopePlan);
        declared = shiftFrom(plan.atFrame, plan.delta);
        if(pushScope){
          completionPlan={...pushScope,explicitTrimContributions:true,restored:{tracks:base.clips.filter(c=>selected.has(c.id)&&!c.insertOwnSpeed).map(c=>({trackId:c.trackId,endFrame:clipEnd(c)+grow}))}};
          completionPlan.ownershipContributions=base.clips.filter(c=>selected.has(c.id)&&!c.insertOwnSpeed).map(c=>({binding:{kind:'clip' as const,clipId:c.id},endFrame:clipEnd(c)+grow}));
        }
        if(scopePlan){const axis=mainVideoClips(input)[0]?.trackId??(input.rippleCompletion??seedRippleCompletion(input)).reference.trackId;
          declared=frame=>axis?scopePlan!.mapFrame(axis,frame):scopePlan!.mapCompletionFrame(undefined,frame);}
        next = rebuild(base, recipes, (frame,trackId) => scopePlan&&trackId?scopePlan.mapFrame(trackId,frame):frame >= plan.atFrame ? frame + plan.delta : frame, false, false,
          base.speed ? { sequenceEndFrame: base.sequenceEndFrame + plan.delta } : undefined,scopePlan?.preserveTrackIds);
        // 従来 trim（:474）と同じく、選択クリップが尺を越えたらそこまで広げる。
        if (!base.speed) next.sequenceEndFrame = Math.max(base.sequenceEndFrame + plan.delta,
          ...next.clips.filter(c => selected.has(c.id)).map(clipEnd));
        document = base; break;
      }
      // clamp は端の位置を隣の接点へ差し替えるだけ。以降の従来 trim は command.frame ではなく frame を使う。
      const frame = plan.kind === 'clamp' ? plan.frame : command.frame;
      const delta = frame - (command.edge === 'start' ? original.startFrame : clipEnd(original));
      for (const clip of document.clips) if (selected.has(clip.id)) {
        const from = command.edge === 'start' ? clip.startFrame + delta : clip.startFrame;
        const to = command.edge === 'end' ? clipEnd(clip) + delta : clipEnd(clip);
        range(from, to);
        if (from === to) throw new SequenceError('INVALID_RANGE', 'クリップには1フレーム以上必要です', [clip.id]);
        recipes.set(clip.id, [{ from, to, start: from }]);
      }
      const registeredTarget=original.speed!==undefined;
      if(delta===0)return document;
      if(scopePlan)completionPlan={...scopePlan,hasEffect:true};
      if(command.linked===false)document=detachInsertOwnLinks(document,selected);
      next = registeredTarget?(command.linked===false||original.speed?.kind==='independent-audio'?rebuild(upgradeNativeSpeedMetadata(document),recipes,frame=>frame,false,false,{grow:true},scopePlan?.preserveTrackIds):rebuild(upgradeNativeSpeedMetadata(document),recipes,frame=>frame,false,true,undefined,scopePlan?.preserveTrackIds)):rebuild(document,recipes,frame=>frame,false,false,undefined,scopePlan?.preserveTrackIds);
      next.sequenceEndFrame = Math.max(document.sequenceEndFrame, ...next.clips.filter(c => selected.has(c.id)).map(clipEnd));
      if(next.speed&&!registeredTarget){
        if(next.sequenceEndFrame!==document.sequenceEndFrame){const end=next.speed.sequenceEndBasis;if(end.kind==='empty-fixed')end.endFrame=next.sequenceEndFrame;
        else end.offsetFrames=next.sequenceEndFrame-speedProjectionForDocument(document).mainEndFrame;}
        if(next.speed.version===2)refreshCaptionBaselines(next);
      }
      break;
    }
    case 'unlink': {
      const selected = targets(document, command.clipIds, true);
      if(!document.clips.some(c=>selected.has(c.id)&&c.linkGroupId))return document;
      next = document.speed?upgradeNativeSpeedMetadata(document):structuredClone(document);
      next=structuredClone(next);
      for (const clip of next.clips) if (selected.has(clip.id)) delete clip.linkGroupId;
      if(document.speed)next=rebuild(next,new Map(),frame=>frame,false,false,{});
      break;
    }
    case 'add-track': {
      if(archiveReservedIds(document).includes(command.track.id))throw new SequenceError('INVALID_DOCUMENT','カット復元記録が所有するトラックIDは再利用できません');
      const index = command.index ?? document.tracks.length;
      if (!Number.isSafeInteger(index) || index < 0 || index > document.tracks.length) throw new SequenceError('INVALID_RANGE', 'トラックの挿入位置が不正です');
      next = structuredClone(document);
      next.tracks.splice(index, 0, structuredClone(command.track));
      break;
    }
    case 'remove-track': {
      if (!document.tracks.some(t=>t.id===command.trackId)) throw new SequenceError('MISSING_TARGET','対象のトラックが見つかりません',[command.trackId]);
      if (document.clips.some(c=>c.trackId===command.trackId)) throw new SequenceError('INVALID_RANGE','クリップを移動または削除して、空にしてからトラックを削除してください',[command.trackId]);
      next=structuredClone(document);
      next.tracks=next.tracks.filter(t=>t.id!==command.trackId);
      for(const clip of next.clips)if(clip.visual?.trackMatte?.trackId===command.trackId)delete clip.visual.trackMatte;
      releaseMainTracks(next,new Set([command.trackId]));
      break;
    }
    case 'set-main-tracks': {
      // 形とトラックの実在・種類は末尾の validateSequenceDocument が見る。
      next=structuredClone(document);next.main=structuredClone(command.main);break;
    }
    case 'set-sequence-format': {
      if(!isUninitializedSequence(document))throw new SequenceError('INVALID_RANGE','素材や編集の記録がある案件では、fps・解像度を変えられません');
      if(!isRational(command.fps)||command.fps.num<=0||!Number.isSafeInteger(command.width)||command.width<1||!Number.isSafeInteger(command.height)||command.height<1)
        throw new SequenceError('INVALID_RANGE','fps・解像度の指定が不正です');
      next=structuredClone(document);next.fps=rational(command.fps.num,command.fps.den);next.resolution={width:command.width,height:command.height};break;
    }
    case 'insert': {
      const reserved=new Set(archiveReservedIds(document));
      if(command.clips.some(c=>reserved.has(c.id)))throw new SequenceError('INVALID_DOCUMENT','カット復元記録が所有するIDは再利用できません');
      if(command.clips.some(c=>c.insertOwnSpeed))throw new SequenceError('INVALID_DOCUMENT','挿入の速度基準には専用登録コマンドが必要です',command.clips.filter(c=>c.insertOwnSpeed).map(c=>c.id));
      next = structuredClone(document);
      next.clips.push(...structuredClone(command.clips));
      next.sequenceEndFrame = Math.max(document.sequenceEndFrame, ...command.clips.map(clipEnd));
      next=rebindSpeedInsert(document,next,command.clips.map(c=>c.id));
      break;
    }
    case 'register-assets': {
      next = structuredClone(document);
      for (const asset of command.assets) {
        const existing = next.assets.find(a => a.id === asset.id);
        if (existing && (existing.fingerprint !== asset.fingerprint || existing.kind !== asset.kind))
          throw new SequenceError('INVALID_DOCUMENT', '同じ素材IDに異なる素材があります', [asset.id]);
        if (!existing) {
          const registered=structuredClone(asset);
          if (registered.kind==='media' && registered.materialFolderId===undefined && registered.origin?.kind==='audio-fix') {
            const sourceId=registered.origin.from;
            const folderId=next.assets.find(source=>source.id===sourceId)?.materialFolderId;
            if(folderId!==undefined)registered.materialFolderId=folderId;
          }
          next.assets.push(registered);
        }
        else if(!existing.textStyleCatalog&&asset.textStyleCatalog)existing.textStyleCatalog=structuredClone(asset.textStyleCatalog);
        else if(existing.textStyleCatalog&&asset.textStyleCatalog){
          // I-6 / I-1: 旧いカタログは packId/version/componentHash を、I-1 以前のカタログは
          // animations を持たない。欠けている項目だけを補い、既に入っている値・source・entries は
          // 上書きしない（凍結資産の同一性を後から書き換えないため）。2 回目は差分が出ない。
          for(const key of ['packId','version','componentHash','animations'] as const)
            if(existing.textStyleCatalog[key]===undefined&&asset.textStyleCatalog[key]!==undefined)
              existing.textStyleCatalog[key]=asset.textStyleCatalog[key] as never;
        }
      }
      break;
    }
    case 'set-material-folder': {
      const folders=document.materialFolders??[];
      const existing=folders.find(folder=>folder.id===command.folderId);
      if((command.expectedName!==undefined&&existing?.name!==command.expectedName)
        ||(command.expectedParentId!==undefined&&(!existing||(existing.parentId??null)!==command.expectedParentId))){
        throw new SequenceError('REVISION_CONFLICT','素材フォルダが変更されました。最新の状態を確認してからやり直してください');
      }
      const name=command.name===undefined?(existing?.name??''):normalizeMaterialFolderName(command.name);
      const parentId=command.parentId===undefined?existing?.parentId:command.parentId;
      const folder={id:command.folderId,name,...(parentId==null?{}:{parentId})};
      next={...document,materialFolders:existing?folders.map(item=>item===existing?folder:item):[...folders,folder]};
      break;
    }
    case 'move-material-to-folder': {
      const asset = document.assets.find(item=>item.id===command.assetId && (item.kind==='media'||item.kind==='image'));
      if (!asset) throw new SequenceError('MISSING_TARGET','移動する素材が見つかりません',[command.assetId]);
      if (command.folderId!==null && !document.materialFolders?.some(folder=>folder.id===command.folderId)) {
        throw new SequenceError('MISSING_TARGET','素材フォルダが見つかりません');
      }
      const moved={...asset};
      if (command.folderId===null) delete moved.materialFolderId;
      else moved.materialFolderId=command.folderId;
      next={...document,assets:document.assets.map(item=>item===asset?moved:item)};
      break;
    }
    case 'remove-asset': {
      if (!document.assets.some(a => a.id === command.assetId))
        throw new SequenceError('MISSING_TARGET', '対象の素材が見つかりません', [command.assetId]);
      const used = sequenceAssetReferences(document, command.assetId);
      if (used.length)
        throw new SequenceError('BROKEN_REFERENCE',
          `使っている素材は外せません（${used.length}か所: ${used.slice(0, 3).map(u => u.detail).join('、')}）`,
          used.flatMap(u => u.clipId ? [u.clipId] : []));
      next = structuredClone(document);
      next.assets = next.assets.filter(a => a.id !== command.assetId);
      // 移行した文書の旧素材の名前の対応表から、この素材を指す項目も外す（部品が名前で読んでいないことは上で確かめた）。
      // 残すと文書の検証が「描画部品の素材参照が不正です」で落ちる。旧カットの履歴の取り込みは、名前が無ければ中身で素材を探す。
      if (next.rendering?.staticFiles)
        for (const name of legacyStaticFileNames(next, command.assetId)) delete next.rendering.staticFiles[name];
      break;
    }
    case 'replace-audio-source': {
      const to = document.assets.find(a => a.id === command.toAssetId);
      if (!to || !document.assets.some(a => a.id === command.fromAssetId))
        throw new SequenceError('MISSING_TARGET', '差し替える素材が見つかりません', [command.fromAssetId, command.toAssetId]);
      const moved = document.clips.filter(c => c.trackId === command.trackId && c.content.kind === 'audio' && c.content.assetId === command.fromAssetId);
      // M7: 何も動かせなかった（指定トラックに fromAssetId の音声クリップが無い）場合は
      // 無変化の成功ではなく拒否する。呼び出し側（UI）が「戻せませんでした」を出せるようにする。
      if (!moved.length) throw new SequenceError('MISSING_TARGET', '差し替える音声クリップが見つかりません', [command.trackId, command.fromAssetId]);
      for (const clip of moved) {
        const content = clip.content; if (content.kind !== 'audio') continue;
        const stream = to.streams.find(s => s.index === content.streamIndex && s.kind === 'audio');
        if (!stream) throw new SequenceError('BROKEN_REFERENCE', '差し替え先に同じ音声ストリームがありません', [clip.id]);
        if (stream.duration !== undefined && compareTime(sourceTimeAt(clip, clipEnd(clip), document.fps), stream.duration) > 0)
          throw new SequenceError('BROKEN_REFERENCE', '差し替え先の音声の長さが足りません', [clip.id]);
      }
      const ids = new Set(moved.map(c => c.id));
      next = structuredClone(document);
      for (const clip of next.clips) {
        if (ids.has(clip.id) && clip.content.kind === 'audio') clip.content.assetId = command.toAssetId;
        if (clip.anchor?.kind === 'source' && ids.has(clip.anchor.clipOccurrenceId)) clip.anchor.sourceAssetId = command.toAssetId;
      }
      const streams = new Set(moved.flatMap(c => c.content.kind === 'audio' ? [c.content.streamIndex] : []));
      for (const transcript of next.transcripts)
        if (transcript.assetId === command.fromAssetId && streams.has(transcript.streamIndex)) transcript.assetId = command.toAssetId;
      break;
    }
    case 'replace-text-style-asset': {
      // 旧資産は消さない。参照だけをクリップ単位で切り替えるので、Undo 1 回で旧描画へ戻る。
      const to = document.assets.find(a => a.id === command.toAssetId);
      if (!to || to.kind !== 'component' || !document.assets.some(a => a.id === command.fromAssetId))
        throw new SequenceError('MISSING_TARGET', '差し替える描画部品が見つかりません', [command.fromAssetId, command.toAssetId]);
      if (!to.textStyleCatalog)
        throw new SequenceError('MISSING_TARGET', '切替先のスタイル部品にカタログがありません', [command.fromAssetId, command.toAssetId]);
      const moved = document.clips.filter(c => c.content.kind === 'telop' && textComponentId(document, c.content) === command.fromAssetId);
      if (!moved.length) throw new SequenceError('MISSING_TARGET', '切り替える字幕が見つかりません', [command.fromAssetId]);
      const ids = new Set(moved.map(c => c.id));
      next = structuredClone(document);
      for (const clip of next.clips) if (ids.has(clip.id) && clip.content.kind === 'telop') clip.content.componentAssetId = command.toAssetId;
      break;
    }
    case 'move-track': {
      const from = document.tracks.findIndex(t => t.id === command.trackId);
      if (from < 0) throw new SequenceError('MISSING_TARGET', '対象のトラックが見つかりません', [command.trackId]);
      if (!Number.isSafeInteger(command.index) || command.index < 0 || command.index >= document.tracks.length)
        throw new SequenceError('INVALID_RANGE', 'トラックの移動先が不正です');
      next = structuredClone(document);
      const track = next.tracks.splice(from, 1)[0]!;
      next.tracks.splice(command.index, 0, track);
      break;
    }
    case 'set-track-mix': {
      const index=document.tracks.findIndex(track=>track.id===command.trackId&&track.kind==='audio');
      if(index<0)throw new SequenceError('MISSING_TARGET','音声トラックが見つかりません',[command.trackId]);
      if(!isAudioTrackMix(command.mix))throw new SequenceError('INVALID_DOCUMENT','トラックの音量とパンが不正です',[command.trackId]);
      const {mix:old,...track}=document.tracks[index]!,{gainDb,pan}=command.mix;
      if(gainDb===(old?.gainDb??0)&&pan===(old?.pan??0))return document;
      next={...document,tracks:document.tracks.map((item,i)=>i!==index?item:gainDb===0&&pan===0?track:{...track,mix:{gainDb,pan}})};
      break;
    }
    case 'rename-track': {
      const original=document.tracks.find(track=>track.id===command.trackId);
      if (!original) throw new SequenceError('MISSING_TARGET','対象のトラックが見つかりません',[command.trackId]);
      const name=normalizeTrackName(command.name);
      if (!name) throw new SequenceError('INVALID_DOCUMENT','トラックの名前が不正です',[command.trackId]);
      if (original.name===MOTION_TRACK_NAME)
        throw new SequenceError('INVALID_DOCUMENT',MOTION_TRACK_RENAME_REASON,[command.trackId]);
      if (name===MOTION_TRACK_NAME)
        throw new SequenceError('INVALID_DOCUMENT',RESERVED_TRACK_NAME_REASON,[command.trackId]);
      if (name===original.name) return document;
      next={...document,tracks:document.tracks.map(track=>track===original?{...track,name}:track)};
      break;
    }
    case 'set-track-enabled': {
      next = structuredClone(document);
      const track = next.tracks.find(t => t.id === command.trackId);
      if (!track) throw new SequenceError('MISSING_TARGET', '対象のトラックが見つかりません', [command.trackId]);
      track.enabled = command.enabled;
      break;
    }
    case 'set-transcript': {
      const value=command.transcript,asset=document.assets.find(asset=>asset.id===value.assetId);
      if(!asset || asset.fingerprint!==command.assetFingerprint)throw new SequenceError('REVISION_CONFLICT','文字起こしの対象素材が変わっています');
      const current=document.transcripts.find(item=>item.assetId===value.assetId && item.streamIndex===value.streamIndex)??null;
      if(transcriptIdentity(current)!==transcriptIdentity(command.before))throw new SequenceError('REVISION_CONFLICT','生成中に文字起こしが変わりました。現在の内容を確認してください');
      next=structuredClone(document);
      const index=next.transcripts.findIndex(item=>item.assetId===value.assetId && item.streamIndex===value.streamIndex);
      if(index<0)next.transcripts.push(structuredClone(value));else next.transcripts[index]=structuredClone(value);
      break;
    }
    case 'set-ducking': {
      const patch=command.patch;
      if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['enabled','strength'].includes(key))
        ||('enabled' in patch&&typeof patch.enabled!=='boolean')||('strength' in patch&&!['weak','mid','strong'].includes(patch.strength!)))
        throw new SequenceError('INVALID_RANGE','BGMの自動音量調整の設定が不正です');
      next=structuredClone(document);next.ducking={...next.ducking,...patch};break;
    }
    case 'set-script': {
      if(command.script!==null)scriptDocumentSchema.parse(command.script);
      if((document.scriptDocument?.text??'')===(command.script?.text??'')) return document;
      next=structuredClone(document);
      if(command.script===null) delete next.scriptDocument;
      else next.scriptDocument=structuredClone(command.script);
      break;
    }
    case 'set-media-direction':
      next = setMediaPlayback(document, command);
      if (next === document) return document;
      break;
    case 'set-media-ramp':
      next=setMediaRamp(document,command);
      if(next===document)return document;
      break;
    case 'update-clip': {
      // 速度の情報（speed・insertOwnSpeed・操作基準）が無い文書では、後処理が next をその場で書き換えないので、対象のクリップだけ複製して
      // ほかは入力と共有する（第7弾）。全体を複製すると差分検証が効かず、字幕 1 件の書き換えで文書全体の検証と正規化が走っていた。
      const index = document.clips.findIndex(c => c.id === command.clipId);
      if (index >= 0 && !document.speed && !document.insertOwnSpeed && !operationBasis(document)) {
        next = {...document, clips: document.clips.slice()};
        next.clips[index] = structuredClone(document.clips[index]!);
      } else next = structuredClone(document);
      const clip = next.clips[index];
      if (!clip) throw new SequenceError('MISSING_TARGET', '対象のクリップが見つかりません', [command.clipId]);
      // Explicit keys keep untrusted callers from changing IDs/time through a property edit.
      if (command.patch.name !== undefined) clip.name = command.patch.name;
      if (command.patch.enabled !== undefined) {
        if (typeof command.patch.enabled !== 'boolean') throw new SequenceError('INVALID_DOCUMENT', 'クリップの有効状態が不正です');
        if (command.patch.enabled) delete clip.enabled;
        else clip.enabled = false;
      }
      if (command.patch.editGroupId === null) delete clip.editGroupId;
      else if (command.patch.editGroupId !== undefined) clip.editGroupId = command.patch.editGroupId;
      if (command.patch.labelColor === null) delete clip.labelColor;
      else if (command.patch.labelColor !== undefined) clip.labelColor = command.patch.labelColor;
      if (command.patch.visual !== undefined) clip.visual = structuredClone(command.patch.visual);
      if (command.patch.content !== undefined) clip.content = structuredClone(command.patch.content);
      const original = document.clips[index]!;
      if (clip.content.kind !== original.content.kind) {
        for (const transition of next.transitions) {
          if (transition.outClipId !== clip.id && transition.inClipId !== clip.id) continue;
          const out = next.clips.find(c => c.id === transition.outClipId)!;
          const incoming = next.clips.find(c => c.id === transition.inClipId);
          assertTransitionMedia(out, incoming, transition.id);
        }
      }
      guardInsertOwnProperty(original,clip);
      next=rebindSpeedProperty(document,next,command.clipId);
      break;
    }
    case 'update-clip-attributes': {
      if (!command.updates.length || command.updates.length > MAX_CLIP_ATTRIBUTE_TARGETS)
        throw new SequenceError('INVALID_RANGE', '一度に反映するクリップを減らしてください。');
      const originals = new Map(document.clips.map(clip => [clip.id, clip]));
      const patches = new Map<string, Partial<SequenceClip>>();
      for (const update of command.updates) {
        const clip = originals.get(update.clipId);
        if (!clip) throw new SequenceError('MISSING_TARGET', '対象のクリップが見つかりません', [update.clipId]);
        if (patches.has(clip.id)) throw new SequenceError('INVALID_RANGE', '同じクリップが複数回指定されています', [clip.id]);
        if ('visual' in update && clip.content.kind !== 'audio') {
          patches.set(clip.id, { visual: update.visual });
        } else if ('gainDb' in update && clip.content.kind === 'audio') {
          const content = { ...clip.content, settings: { ...clip.content.settings, gainDb: update.gainDb } };
          if(command.intent === 'reset')delete content.volumeCurve;
          patches.set(clip.id, {content});
        } else {
          throw new SequenceError('INVALID_DOCUMENT', 'クリップに適用できない属性です', [clip.id]);
        }
      }
      if (document.speed || document.insertOwnSpeed || operationBasis(document)) {
        // 保存基準を持つ属性変更は通常の update-clip と同じ手順で基準にも反映する。
        const commands: SequenceCommand[] = Array.from(patches, ([clipId, patch]) => ({ type: 'update-clip', clipId, patch }));
        return applySequenceCommandInternal(document, { type: 'batch', commands }, silenceChild, knownContent, out);
      }
      next = {...document, clips: document.clips.map(clip => {
        const patch = patches.get(clip.id);
        if (!patch) return clip;
        const edited = {...clip, ...structuredClone(patch)};
        guardInsertOwnProperty(clip, edited);
        return edited;
      })};
      break;
    }
    case 'update-archived-clip': {
      next = structuredClone(document);
      writeArchivedClip(next, command.entryId, command.clipId, command.patch);
      break;
    }
    case 'swap-usage-content': {
      if (command.live.length + command.archived.length > MAX_USAGE_SWAP_TARGETS) throw new SequenceError('INVALID_RANGE', 'まとめる編集操作が多すぎます');
      // 送られた片が1つの使用箇所の全片と一致し、変えてよいキーだけを変えていること（HTTP から直接送られても一部や別の片は書き換えない）。
      assertWholeUsage(document, command);
      // 複製と検証（末尾）を1回にして、update-clip と同じ規則（明示したキーだけ・挿入独自速度の保護・速度の付け直し）を片ごとに当てる。
      next = structuredClone(document);
      const clips = new Map(next.clips.map(c => [c.id, c])), originals = new Map(document.clips.map(c => [c.id, c]));
      for (const item of command.live) {
        const clip = clips.get(item.clipId)!; // assertWholeUsage が実在を確かめ済み
        if (item.patch.name !== undefined) clip.name = item.patch.name;
        clip.content = structuredClone(item.patch.content);
        guardInsertOwnProperty(originals.get(item.clipId)!, clip);
        // 画像・BGM では速度の付け直しは文書をそのまま返すか例外を投げる。作り直しが要る片は到達しない想定なので、遅い逐次経路を残さず拒否する。
        if (rebindSpeedProperty(document, next, item.clipId) !== next) throw new SequenceError('INVALID_DOCUMENT', '使用箇所の差し替えで速度の付け直しが必要な片があります', [item.clipId]);
      }
      for (const item of command.archived) writeArchivedClip(next, item.entryId, item.clipId, item.patch);
      break;
    }
    case 'restyle-captions': {
      const included = command.includeHandAdjusted ?? [], requested = [...command.clipIds, ...included];
      if (!requested.length || requested.length > MAX_CLIP_ATTRIBUTE_TARGETS || new Set(requested).size !== requested.length)
        throw new SequenceError('INVALID_RANGE', '一度に当てる字幕を減らしてください。');
      const parsed = approvedCaptionStyleSchema.safeParse(command.style);
      if (!parsed.success) throw new SequenceError('INVALID_DOCUMENT', 'スタイルの値が不正です');
      const first = document.clips.find(c => c.id === requested[0]);
      if (!first) throw new SequenceError('MISSING_TARGET', '対象の字幕が見つかりません', [requested[0]!]);
      // 当てる時に計画を作り直す（画面の古い一覧・先に入った別の編集・HTTP からの直接送信に備える）。
      // 当てる = 今も対象の字幕 ＋ 明示して足した「手で直してある」字幕。一覧の後で手直し側に回った字幕は、明示が無ければ黙って飛ばす。
      const plan = planCaptionRestyle(document, parsed.data, first.trackId), targets = new Set(plan.targets.map(t => t.clipId)), hand = restyleHandAdjustedIds(plan);
      const blocked = requested.filter(id => !targets.has(id) && !hand.has(id));
      if (blocked.length) throw new SequenceError('INVALID_RANGE', 'この字幕には当てられません。一覧を開き直してください。', blocked);
      const includedSet = new Set(included), clipIds = requested.filter(id => targets.has(id) || includedSet.has(id));
      if (!clipIds.length) throw new SequenceError('INVALID_RANGE', '当てられる字幕がありません。一覧を開き直してください。', requested);
      const originals = new Map(document.clips.map(c => [c.id, c]));
      if (document.speed || document.insertOwnSpeed || operationBasis(document)) {
        // 保存基準を持つ案件では update-clip-attributes と同じく update-clip の手順で基準にも反映する（1 回の取り消しのまま）。
        const commands: SequenceCommand[] = clipIds.map(clipId => {
          const edited = restyledClip(document, originals.get(clipId)!, parsed.data);
          return { type: 'update-clip', clipId, patch: { content: edited.content, ...(edited.visual ? { visual: edited.visual } : {}) } };
        });
        return applySequenceCommandInternal(document, { type: 'batch', commands }, silenceChild, knownContent, out);
      }
      next = structuredClone(document);
      for (const clipId of clipIds) {
        const index = next.clips.findIndex(c => c.id === clipId), original = originals.get(clipId)!;
        next.clips[index] = restyledClip(document, original, parsed.data);
        guardInsertOwnProperty(original, next.clips[index]!);
      }
      break;
    }
    case 'apply-text-style-all': {
      const asset=document.assets.find(item=>item.id===command.assetId&&item.kind==='component');
      if(!asset?.textStyleCatalog)throw new SequenceError('MISSING_TARGET','スタイルの部品が見つかりません。スタイル一覧を開き直してください。',[command.assetId]);
      if(!asset.textStyleCatalog.entries.some(entry=>entry.id===command.styleId))
        throw new SequenceError('INVALID_RANGE','このスタイル番号は一覧にありません。もう一度選んでください。');
      // Imported headings can also be telops. The inspector scopes bulk edits to their track.
      if(command.trackId!==undefined&&!document.tracks.some(track=>track.id===command.trackId))
        throw new SequenceError('MISSING_TARGET','適用先のトラックが見つかりません。',[command.trackId]);
      // 解除するのは「移行先が宣言していない動き」だけ。全件を none にすると、確認画面が
      // 数えた件数（telopClipsLosingAnimation）より多くの字幕を壊す（I-3）。
      // 全件が command.styleId になるので、判定もそのスタイルの宣言で行う（裁定 5）。
      const support=assetAnimationSupport(asset,command.styleId);
      next=structuredClone(document);
      for(const clip of next.clips){
        if(clip.content.kind!=='telop'||(command.trackId!==undefined&&clip.trackId!==command.trackId))continue;
        clip.content.textMode='component';clip.content.componentAssetId=command.assetId;clip.content.data.template=command.styleId;
        // 動きの解除とスタイル変更は 1 コマンド＝ 1 Undo にまとめる。字幕 300 行の案件では
        // update-clip を並べると MAX_SEQUENCE_COMMAND_LEAVES（50）を超えるため batch は使えない。
        const animation=clip.content.data.animation as TelopAnimationId|undefined;
        if(command.clearUnsupportedAnimations&&animation!==undefined&&animation!=='none'
          &&!supportsAnimation(support,animation))clip.content.data.animation='none';
      }
      break;
    }
    case 'set-text-style-hidden': {
      if(!document.assets.some(item=>item.id===command.assetId&&item.kind==='component'))
        throw new SequenceError('MISSING_TARGET','スタイルの部品が見つかりません。',[command.assetId]);
      const hidden=[...new Set(command.hidden)].filter(hid=>Number.isSafeInteger(hid)&&hid>0).sort((a,b)=>a-b);
      next=structuredClone(document);
      next.textStylePrefs={hidden:{...next.textStylePrefs?.hidden,[command.assetId]:hidden}};
      break;
    }
  }
  const rebindReferences=!['batch','resize-cut-boundary','upgrade-native-speed-operations','set-native-global-speed','set-native-main-speed','reset-native-main-speed'].includes(command.type);
  const ownershipSource=ownershipFragments(next);
  const ownershipIds=ownershipIdsFor(next);
  if(input.rippleCompletion&&next===input&&!completionPlan?.hasEffect)return input;
  if(input.rippleCompletion||completionPlan?.mode==='scoped'){
    // Fragment/source projection is complete. Reconnect operation references,
    // then finalize ordinary axes/E before timing and caption baselines read E.
    const projectedEnd=next.sequenceEndFrame;
    const finalizeCompletion=(candidate:SequenceDocument)=>updateRippleCompletion(input,effect,completionPlan,candidate,ownershipSource,ownershipIds);
    next=rebindReferences?rebindOperationBasis(document,next,finalizeCompletion,scopePlan?.preserveTrackIds??restorePreserved):finalizeCompletion(next);
    if(next.speed?.version===2&&next.sequenceEndFrame!==projectedEnd&&command.type!=='batch'&&command.type!=='resize-cut-boundary'){
      const oldLedgers=new Map(captionLedgers(input).map(l=>[l.captionId,captionInputDigest(l)]));
      const unchanged=scopePlan?captionLedgers(next).filter(l=>oldLedgers.get(l.captionId)===captionInputDigest(l)).map(l=>l.captionId):[];
      next=unshareSpeedClips(input,next);
      refreshCaptionBaselines(next,scopePlan?.preserveTrackIds??restorePreserved,unchanged);
    }
  }else{
    // Schema2 retains the exact established completion/rebinding order.
    if(effect.type!=='restore-cut'&&effect.type!=='resize-cut-boundary')next=rebindInsertOwnCompletion(document,next,effect);
    if(rebindReferences)next=rebindOperationBasis(document,next);
  }
  // 指示点は命令の前の文書から毎回付け替える（batch・resize-cut-boundary は子の命令を applySequenceCommand で通すので子ごとに付け替え済み。親でもう一度動かさない）。
  if(input.editNotes?.length&&command.type!=='batch'&&command.type!=='resize-cut-boundary'&&command.type!=='trim-visible-tail-gap')next=relocateEditNotes(input,next,timelineShift(input,command,effect,next,declared));
  if(scopePlan)assertRippleScopePreserved(input,next,scopePlan);
  if(restorePreserved)assertRippleScopePreserved(input,next,{preserveTrackIds:restorePreserved});
  // sequenceContentBytes(next) が next を検証もするので、その後の validateSequenceDocument(next) は重複だった（実案件 3 MB で 10 ms）。
  // 第3弾: 入力（検証済み）と同じ参照の部分は再検査を省く差分検証。rebuild が transcripts・assets・tracks と触っていないクリップを共有して返す。
  if (!silenceChild) { const content = batchContent?.document === next && batchContent.content !== undefined ? batchContent.content : sequenceContentBytes(next, input); if (out) out.content = content; if (content === originalContent) return document; }
  next.revision = nextRevision(document.revision);
  if(ownershipSource)rememberOwnershipFragments(next,ownershipSource.fragments,ownershipSource.captionParts,ownershipSource.merges);
  return next;
}
/**
 * refreshCaptionBaselines writes into speed clips in place. The completion update copies only what it writes,
 * so a speed clip can still be the input's own object (for example when the command left the input as is).
 * Such clips get their own copy first; clips the command already rebuilt are written as before.
 */
function unshareSpeedClips(input:SequenceDocument,next:SequenceDocument):SequenceDocument{
  const inputClips=new Set(input.clips);
  const inputSpeeds=new Set(input.clips.map(clip=>clip.speed));
  const shared=(clip:SequenceClip)=>clip.speed!==undefined&&(inputClips.has(clip)||inputSpeeds.has(clip.speed));
  if(!next.clips.some(shared))return next;
  return {...next,clips:next.clips.map(clip=>shared(clip)?structuredClone(clip):clip)};
}
/** 版は安全な整数の範囲に収める。以前は加算後の全文検証が見ていた（Codex レビュー 2026-10-17 P2）。 */
export function nextRevision(revision: number): number {
  const next = revision + 1;
  if (!Number.isSafeInteger(next)) throw new SequenceError('INVALID_DOCUMENT', '編集データの時刻または版が不正です');
  return next;
}
