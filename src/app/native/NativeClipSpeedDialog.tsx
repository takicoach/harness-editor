import { useEffect, useRef, useState } from 'react';
import { useFocusTrap } from '../useFocusTrap';
import { hasRateRamp, isReverseMedia } from '../../core/sequence/mediaSourceTime';
import { mediaDirectionIssue, mediaPlaybackDuration, mediaPlaybackPeers } from '../../core/sequence/mediaPlaybackEdit';
import { clipEnd, isMediaContent, type SequenceClip, type SequenceDocument } from '../../core/sequence/model';
import { compareTime, divideTime, multiplyTime, rational, rationalFromDecimal, timeNumber, type Rational } from '../../core/sequence/time';
import { projectInsertOwnSpeed, registerInsertOwnSpeed } from '../../core/sequence/speedProjection';
import { speedProjectionForBasisState } from '../../core/sequence/speedBasisProjection';
import { insertOwnRegistrationIssue } from '../../core/sequence/insertOwnSpeed';
import { nativeSpeedRate } from '../../core/sequence/speedCommandValidation';
import { formatTimecode } from '../../shared/timecode';
import type { SequenceCommand } from '../../core/sequence/commands';
import { isEscape } from './keyboard';
import { normalizeTrackNumber } from './NativeInspectorFields';
import { parseEntry } from './timecodeEntry';
import { SPEED_PERCENT_DIGITS } from './speedScale';

export function clipSpeedEdit(doc: SequenceDocument, clip: SequenceClip, locks: ReadonlySet<string>) {
  if (!isMediaContent(clip.content)) return null;
  const providerId = clip.speed?.kind === 'main-audio' ? clip.speed.providerId : clip.id;
  const provider = doc.clips.find(item => item.id === providerId);
  const main = provider?.speed?.kind === 'main' && doc.speed ? provider.speed : null;
  if (clip.speed && !main) return null;
  if (locks.has(clip.trackId) || doc.clips.some(item =>
    locks.has(item.trackId) && ((clip.linkGroupId && item.linkGroupId === clip.linkGroupId) ||
      (main && (item.id === provider?.id || item.speed?.kind === 'main-audio' && item.speed.providerId === provider?.id))))) return null;
  const peers = mediaPlaybackPeers(doc, clip);
  const reverse = isReverseMedia(clip), reverseReason = mediaDirectionIssue(doc, peers), rampReason = mediaDirectionIssue(doc, peers, true);
  if (!reverse && !hasRateRamp(clip) && !main && (insertOwnRegistrationIssue(doc, clip) || peers.some(peer => !!peer.insertOwnSpeed !== !!clip.insertOwnSpeed))) return null;
  const rate = clip.content.rate;
  let placement: ReturnType<typeof registerInsertOwnSpeed> | null = null;
  try {
    nativeSpeedRate(rate);
    if (!main && !reverse && !hasRateRamp(clip)) placement = clip.insertOwnSpeed?.placement ?? registerInsertOwnSpeed(clip.startFrame, clipEnd(clip), rate);
  } catch { return null; }
  function duration(next: Rational, backwards = reverse) {
    if (reverse || backwards || hasRateRamp(clip)) return mediaPlaybackDuration(clip, next);
    if (placement) return projectInsertOwnSpeed(placement, next).endFrame - placement.startFrame;
    const projected = speedProjectionForBasisState({speed: {...doc.speed!, projectionPolicy:'split-rate-v1'}, clips: doc.clips.map(item =>
      item.id === provider!.id ? {...item, speed:{...main!,override:next}} : item)});
    const entry = projected.entries.find(item => item.ownerId === provider!.id)!;
    return entry.endFrame - entry.startFrame;
  }
  function operation(next: Rational, backwards = reverse): SequenceCommand {
    if (reverse || backwards || hasRateRamp(clip)) return {type:'set-media-direction',clipId:clip.id,reverse:backwards,
      ...(compareTime(next,rate)!==0 ? {rate:next} : {})};
    if (main) return {type:'set-native-main-speed',clipId:provider!.id,rate:next};
    const change = {type:'set-native-insert-own-speed',clipId:clip.id,rate:next,linked:true} as const;
    return clip.insertOwnSpeed ? change : {type:'batch',commands:[{type:'register-native-insert-own-speed',clipId:clip.id,linked:true},change]};
  }
  return {rate, reverse, reverseReason, rampReason, transitionLocked: peers.some(peer => doc.transitions.some(t => t.outClipId === peer.id || t.inClipId === peer.id)), exposure:main?.span ?? placement?.exposure ?? multiplyTime(rational(clip.durationFrames), rate), duration, operation};
}

const percent = (rate: Rational) => String(Number((timeNumber(rate) * 100).toFixed(SPEED_PERCENT_DIGITS)));

export function NativeClipSpeedDialog({clip, fps, edit, onClose, onSave}: {
  clip: SequenceClip; fps: number; edit: NonNullable<ReturnType<typeof clipSpeedEdit>>;
  onClose(): void; onSave(rate: Rational, reverse: boolean): Promise<boolean>;
}) {
  const dialog = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState({field:'speed',value:percent(edit.rate)});
  const [saving, setSaving] = useState(false);
  const [reverse,setReverse] = useState(edit.reverse);
  const ramp=hasRateRamp(clip);
  // 転換の重なりは長さの変化に追従できないので、逆再生の扱いになる間は速度・長さを変えさせない。
  const locked=edit.transitionLocked&&(reverse||edit.reverse);
  useFocusTrap(dialog);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus(); input.current?.select();
    return () => previous?.focus({preventScroll:true});
  }, []);
  let rate: Rational | null = null, frames: number | null = null;
  try {
    if (locked) rate = edit.rate;
    else if (draft.field === 'speed') {
      const value = normalizeTrackNumber(draft.value);
      rate = value === percent(edit.rate) ? edit.rate : nativeSpeedRate(divideTime(rationalFromDecimal(value), rational(100)));
    } else {
      const wanted = parseEntry(draft.value, fps);
      if (wanted) rate = wanted === clip.durationFrames ? edit.rate : nativeSpeedRate(divideTime(edit.exposure, rational(wanted)));
    }
    if (rate) frames = rate === edit.rate ? clip.durationFrames : edit.duration(rate, reverse);
  } catch { rate = null; }
  const close = () => { if (!saving) onClose(); };
  return <div className="native-dialog-backdrop" onClick={close}>
    <form ref={dialog} className="native-dialog native-clip-edit-dialog" role="dialog" aria-modal="true" aria-label="クリップの速度と長さ"
      onClick={event => event.stopPropagation()} onKeyDown={event => {
        event.stopPropagation();
        if (isEscape(event.nativeEvent)) { event.preventDefault(); close(); }
      }} onSubmit={event => {
        event.preventDefault();
        if (!rate || !frames || saving) return;
        if (compareTime(rate, edit.rate) === 0 && reverse === edit.reverse) { onClose(); return; }
        setSaving(true);
        void onSave(rate, reverse).then(ok => { if (ok) onClose(); else setSaving(false); });
      }}>
      <div className="native-dialog-head"><strong>クリップの速度と長さ</strong></div>
      <p className="native-subtle">{clip.name}</p>
      <label className="native-property"><span>速度（%）</span><input ref={input} inputMode="decimal" disabled={saving||ramp||locked}
        value={draft.field === 'speed' ? draft.value : rate ? percent(rate) : ''}
        onChange={event => setDraft({field:'speed',value:event.target.value})}/></label>
      <label className="native-property"><span>長さ（時:分:秒:コマ）</span><input inputMode="decimal" disabled={saving||ramp||locked}
        value={draft.field === 'duration' ? draft.value : frames === null ? '' : formatTimecode(frames, fps)}
        onChange={event => setDraft({field:'duration',value:event.target.value})}/></label>
      <label className="native-check" title={edit.reverseReason}>
        <input type="checkbox" checked={reverse} onChange={event=>setReverse(event.target.checked)} disabled={saving || !!edit.reverseReason}/>逆再生
      </label>
      {locked && <p className="native-subtle">転換があるクリップは、速度と長さを変えられません（逆再生の切り替えだけできます）。</p>}
      {ramp && <p className="native-subtle">途中の速度は「途中の速度を変更」から調整できます。</p>}
      {edit.reverseReason && <p className="native-subtle">{edit.reverseReason}</p>}
      <p className="native-subtle" role={rate ? undefined : 'status'}>{rate ? '速度は10〜1600%で指定できます。' : '現在の素材で使える速度または長さを入力してください（10〜1600%）。'}</p>
      <div className="export-actions"><button type="button" className="export-cancel" disabled={saving} onClick={close}>キャンセル</button>
        <button type="submit" className="export-start" disabled={saving || !rate || !frames}>変更する</button></div>
    </form>
  </div>;
}
