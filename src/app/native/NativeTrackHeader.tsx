// src/app/native/NativeTrackHeader.tsx
import type { MouseEvent } from 'react';
import { Icon } from '../Icon';
import { NativePreparingButton } from './NativePreparingButton';
import { NativeViewMenu } from './NativeViewMenu';

const TARGET_TITLE = '対象（再生位置で切る・つなぎ目へ移る・前後を詰める・リフトで使う段）';
const LOCK_TITLE = 'ロック（この画面の手作業の編集を止めます。開き直すと外れます。AI の編集・無音カットには効きません）', UNLOCK_TITLE = 'ロックを外す';
const TRACK_LOCKED = 'ロック中の段です（鍵を外すと使えます）';
const SOLO_LOCKED = '無音カットの試聴中・試し差し替え中はソロを使えません（終わると元に戻ります）';

import type { TrackHeaderProps } from './trackPlacement';

/** Track 系の配置のトラック見出し（設計 §5・§6）: 番号の箱・名前・道具・目／M と S（音声だけ）のボタン。Harness の見出し（NativeTimeline）は変えない。 */
export function NativeTrackHeader({ track, number, showName, disabled, onToggleEnabled, soloed, onToggleSolo, soloDisabled = false, targeted, onToggleTarget, locked, onToggleLock, sourceControls, tools, resizer, onPreparing }: TrackHeaderProps) {
  const audio = track.kind === 'audio';
  const name = showName && <span className="native-track-name native-ptl-name" title={track.name}>{track.name}</span>;
  /** マウスで押してもフォーカスを残さない（残ると :focus-within で道具が出て名前の幅が詰まる）。キーボードのフォーカスと操作は妨げない。 */
  const keepFocus = (event: MouseEvent) => event.preventDefault();
  return <div className={audio ? 'native-track-label native-ptl-header native-ptl-audio' : 'native-track-label native-ptl-header'} data-locked={locked ? '' : undefined} data-track-controls={onPreparing ? '' : undefined}>
    {sourceControls && <button type="button" className="native-ptl-patch" aria-label={track.name+'に入れる素材を指定'}
      aria-pressed={sourceControls.destination} disabled={disabled||!sourceControls.canRoute} onMouseDown={keepFocus} onClick={sourceControls.onDestination}
      title="素材プレビューの挿入・上書き先。もう一度押すと自動に戻ります"><Icon name="panel-left" size={14}/></button>}
    {/* 鍵（設計 §4(b)(c)）。24 角の自作の絵: 切は開いた鍵、入は閉じた鍵。名前と title は設計の自作の言い回し */}
    <button type="button" className="native-ptl-lock" aria-label={`${track.name}をロック`} aria-pressed={locked} title={locked ? UNLOCK_TITLE : LOCK_TITLE} onMouseDown={keepFocus} onClick={onToggleLock}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="6.5" width="8" height="6" rx="1" fill="currentColor"/><path d={locked ? 'M4.5 6.5V4.5a2.5 2.5 0 0 1 5 0v2' : 'M4.5 6.5V4.5a2.5 2.5 0 0 1 5 0V3'} fill="none" stroke="currentColor" strokeWidth="1.4"/></svg></button>
    {/* 番号の箱（設計 §4(a)(c)）。名前と title は設計の自作の言い回し。ダブルクリックの 2 回目は数えない（計画の未決 U7） */}
    <button type="button" className="native-ptl-target" aria-label={`${track.name}を対象にする`} aria-pressed={targeted} title={TARGET_TITLE}
      onMouseDown={keepFocus} onClick={event => { if (event.detail <= 1) onToggleTarget(); }}>{number}</button>
    {sourceControls && <button type="button" className="native-ptl-sync" aria-label={track.name+'を詰める編集に追従'}
      aria-pressed={sourceControls.follows} disabled={disabled} onMouseDown={keepFocus} onClick={sourceControls.onFollow}
      title="素材の挿入・後ろを詰めて削除に追従するかを切り替えます。直接の挿入先は追従を切っていても開きます"><Icon name="link" size={14}/></button>}
    {!onPreparing && <>{name}{tools}</>}
    <button type="button" className="native-track-toggle native-ptl-toggle" data-kind={audio ? 'mute' : 'eye'} aria-label={audio ? `${track.name}をミュート` : `${track.name}を表示`}
      title={locked ? TRACK_LOCKED : audio ? (track.enabled ? 'ミュート' : 'ミュート解除') : (track.enabled ? '非表示にする' : '表示する')}
      aria-pressed={audio ? !track.enabled : track.enabled} disabled={disabled || locked} onMouseDown={keepFocus} onClick={onToggleEnabled}>{audio ? 'M' : <Icon name={track.enabled ? 'eye' : 'eye-off'} size={14} />}</button>
    {/* 名前は状態を含めず、押した状態は aria-pressed で伝える（.sdd/final-review.md の M-12 を持ち込まない。名前と title は未決 U3 の仮の値） */}
    {audio && <button type="button" className="native-track-toggle native-ptl-toggle" data-kind="solo" aria-label={`${track.name}のソロ`}
      title={locked ? TRACK_LOCKED : soloDisabled ? SOLO_LOCKED : soloed ? 'ソロを解除' : 'ソロ'} aria-pressed={soloed} disabled={soloDisabled || locked} onMouseDown={keepFocus} onClick={onToggleSolo}>S</button>}
    {onPreparing && audio && <NativePreparingButton control="track:record" label={track.name + 'に録音'} icon="volume" className="native-ptl-record" tipSide="right" onNotice={onPreparing} />}
    {onPreparing && <div className="native-ptl-track-access" data-show-name={showName || undefined} title={track.name}>
      {name}
      <NativeViewMenu label={track.name + 'のトラック設定'} iconOnly>{tools}</NativeViewMenu>
    </div>}
    {resizer}
  </div>;
}

export default NativeTrackHeader;
