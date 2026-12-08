// src/app/native/trackEditing/keyEffect.ts
import { adjacentEditNotes } from '../../../core/sequence/editNotes';
import type { SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import type { ActionId } from '../keymap/actions';
import type { NativeRange } from '../NativeTimeline';
import { planAddEdit, planAddEditAll } from './clipOps';
import { planClear, planRippleDelete } from './deleteOps';
import { nextEditPoint, playheadSelection, prevEditPoint } from './editPoints';
import { zoomStep } from './editTools';
import { NO_MARKS, clearIn, clearOut, markIn, markOut, markedRange, type InOutMarks } from './inOut';
import { lockedPlan } from './lockAdjust';
import type { OpPlan } from './opPlan';
import { planTargetedExtract, planLift } from './rangeOps';
import { NO_TARGET_OVERRIDES, resolveTargets, toggleKindTargets, type TargetOverrides } from './trackTargets';
import { planTrimNextToPlayhead, planTrimPrevToPlayhead } from './trimOps';
import { NO_LOCKS, type TrackLocks } from './trackLock';
import { planMoveToNeighborTrack } from './trackTools';

export type TrackEffect =
  | { kind: 'marks'; marks: InOutMarks }
  | { kind: 'seek'; frame: number }
  | { kind: 'zoom'; zoom: number }
  | { kind: 'fit' }
  | { kind: 'selection'; clipIds: string[] }
  | { kind: 'notice'; text: string }
  | { kind: 'targets'; overrides: TargetOverrides }
  | { kind: 'command'; command: SequenceCommand; seekTo?: number; clearMarks?: boolean; afterNotice?: string };
export interface TrackContext { document: SequenceDocument; frame: number; selected: readonly string[]; range: NativeRange | null; marks: InOutMarks; zoom: number; minZoom: number;
  /** 対象トラックの差分（設計 §4(a)）。省略時は差分なし（既定の対象）。 */
  targetOverrides?: TargetOverrides;
  /** ロック中の段（設計 §4(b) 3c）。省くと鍵なし。追加の編集配置系の編集タブ以外では空を渡す。 */
  locks?: TrackLocks; noFollow?:TrackLocks }

/** 文書を変える操作。試し差し替え中は送らずに知らせる（NativeWorkspace）。 */
export const TRACK_EDIT_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
  'insert-paste-clips', 'toggle-clip-enabled', 'paste-clip-attributes', 'group-clips', 'ungroup-clips', 'queue-video-export',
  'create-material-folder', 'remove-marker-at-playhead',
  'source-insert', 'source-overwrite', 'add-marker', 'cut-clips', 'paste-clips', 'duplicate-clips', 'nudge-left', 'nudge-right', 'nudge-left-five', 'nudge-right-five', 'move-clip-up', 'move-clip-down', 'lift', 'extract', 'add-edit', 'add-edit-all', 'clear-selection', 'ripple-delete-selection', 'trim-prev-to-playhead', 'trim-next-to-playhead',
]);

const fromPlan = (plan: OpPlan): TrackEffect | null => plan === null ? null : 'notice' in plan ? { kind: 'notice', text: plan.notice } : { kind: 'command', ...plan };
const seek = (frame: number | null, doc: SequenceDocument): TrackEffect | null =>
  frame === null ? null : { kind: 'seek', frame: Math.min(frame, Math.max(0, doc.sequenceEndFrame - 1)) };

/** 追加の編集配置の操作 ID を、画面がすること 1 つに変える。工具 2 つと追加の編集配置以外の操作は null（呼び出し側の従来の分岐へ進む）。 */
export function trackKeyEffect(id: ActionId, ctx: TrackContext): TrackEffect | null {
  const { document: doc, frame } = ctx, range = () => markedRange(ctx.marks, doc.sequenceEndFrame);
  const overrides = ctx.targetOverrides ?? NO_TARGET_OVERRIDES, targets = () => resolveTargets(doc, overrides);
  // 通常の編集は開いた側へ組み替え、詰める編集は保護段を核へ渡す。送信前の共通検査は両方に効く。
  const locks = ctx.locks ?? NO_LOCKS, partial = (plan: OpPlan) => fromPlan(lockedPlan(doc, plan, locks));
  switch (id) {
    case 'mark-in': return { kind: 'marks', marks: markIn(ctx.marks, frame) };
    case 'mark-out': return { kind: 'marks', marks: markOut(ctx.marks, frame) };
    case 'mark-clip': {
      const [id]=playheadSelection(doc,frame,targets(),overrides,locks,false);
      const clip=doc.clips.find(item=>item.id===id);
      return clip
        ? {kind:'marks',marks:{inFrame:clip.startFrame,outFrame:clipEnd(clip)-1}}
        : {kind:'notice',text:'対象トラックのクリップに再生位置を合わせてください。'};
    }
    case 'clear-in': return { kind: 'marks', marks: clearIn(ctx.marks) };
    case 'clear-out': return { kind: 'marks', marks: clearOut(ctx.marks) };
    case 'clear-in-out': return { kind: 'marks', marks: NO_MARKS };
    case 'go-in': return seek(ctx.marks.inFrame, doc);
    case 'go-out': return seek(ctx.marks.outFrame, doc);
    case 'go-prev-marker': return seek(adjacentEditNotes(doc.editNotes ?? [], frame).previous?.frame ?? null, doc);
    case 'go-next-marker': return seek(adjacentEditNotes(doc.editNotes ?? [], frame).next?.frame ?? null, doc);
    case 'go-prev-edit': return seek(prevEditPoint(doc, frame, targets(), overrides), doc);
    case 'go-next-edit': return seek(nextEditPoint(doc, frame, targets(), overrides), doc);
    case 'zoom-in': return { kind: 'zoom', zoom: zoomStep(ctx.zoom, 1, ctx.minZoom) };
    case 'zoom-out': return { kind: 'zoom', zoom: zoomStep(ctx.zoom, -1, ctx.minZoom) };
    case 'zoom-fit': return { kind: 'fit' };
    case 'select-all-clips': return {kind:'selection', clipIds:doc.clips.filter(clip => !locks.has(clip.trackId) && clip.content.kind !== 'scene-fade').map(clip => clip.id)};
    case 'toggle-clip-enabled': {
      const clips = doc.clips.filter(clip => ctx.selected.includes(clip.id));
      if (!clips.length) return null;
      if (clips.some(clip => locks.has(clip.trackId))) return {kind:'notice',text:'選択したトラックのロックを外してください。'};
      const enabled = clips.every(clip => clip.enabled === false);
      return {kind:'command',command:{type:'batch',commands:clips.map(clip => ({type:'update-clip',clipId:clip.id,patch:{enabled}}))}};
    }
    case 'deselect-clips': return {kind:'selection', clipIds:[]};
    case 'move-clip-up': case 'move-clip-down':
      return fromPlan(planMoveToNeighborTrack(doc, ctx.selected, id === 'move-clip-up' ? -1 : 1, locks));
    case 'lift': return partial(planLift(doc, range(), targets(), overrides));
    case 'extract': return fromPlan(planTargetedExtract(doc,range(),targets(),overrides,locks));
    case 'nudge-left': case 'nudge-right': case 'nudge-left-five': case 'nudge-right-five': {
      const deltaFrames = { 'nudge-left': -1, 'nudge-right': 1, 'nudge-left-five': -5, 'nudge-right-five': 5 }[id];
      return ctx.selected.length ? partial({ command: { type: 'move', clipIds: [...ctx.selected], deltaFrames } }) : null;
    }
    case 'add-edit': return partial(planAddEdit(doc, frame, ctx.selected, targets(), overrides));
    case 'add-edit-all': return partial(planAddEditAll(doc, frame));
    case 'clear-selection':
      return ctx.range
        ? fromPlan(planRippleDelete(doc, [], ctx.range, locks, ctx.noFollow))
        : partial(planClear(doc, ctx.selected, null, locks));
    case 'ripple-delete-selection': return fromPlan(planRippleDelete(doc, ctx.selected, ctx.range, locks, ctx.noFollow));
    case 'trim-prev-to-playhead': return fromPlan(planTrimPrevToPlayhead(doc, frame, targets(), overrides, locks));
    case 'trim-next-to-playhead': return fromPlan(planTrimNextToPlayhead(doc, frame, targets(), overrides, locks));
    case 'toggle-audio-targets': return { kind: 'targets', overrides: toggleKindTargets(doc, ctx.targetOverrides ?? NO_TARGET_OVERRIDES, 'audio') };
    case 'toggle-video-targets': return { kind: 'targets', overrides: toggleKindTargets(doc, ctx.targetOverrides ?? NO_TARGET_OVERRIDES, 'visual') };
    default: return null;
  }
}
