import { Fragment, forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import type { EditButtonSetting } from '../layout/editButtonLayout';
import { NativePreparingButton } from './NativePreparingButton';
import { showEditButton, showPreparingControl, type PreparingControl } from './preparingControls';
import { downloadFrame } from './downloadFrame';
import { formatTimecode } from '../../shared/timecode';
import { TrackTimecodeEntry } from './trackPlacement';
import { frameSeconds, timeNumber, type Rational } from '../../core/sequence/time';
import {FRAME_STEPS, type ActionId} from './keymap/actions';
import {shuttleAction,type ShuttlePlayer} from './shuttleKeys';
import type { SourceMediaPart, SourceMonitorEdit, SourceMonitorRange } from './editing/sourceMonitorEdits';

const STOPPED = { at: 0, duration: 0, playing: false, muted: false };
const SOURCE_OPTIONS = [
  ['source-options:magnification', '素材の表示倍率', 'search'],
  ['source-options:marker-settings', 'ソースマーカーの設定', 'message'],
  ['source-options:playback-resolution', '素材の再生解像度', 'film'],
  ['source-options:monitor-settings', '素材プレビューの設定', 'sliders'],
] as const satisfies readonly (readonly [PreparingControl, string, Parameters<typeof Icon>[0]['name']])[];

type Props = {
  media: HTMLMediaElement | null;
  fps: Rational;
  canFit?: boolean;
  canPlaceEitherStream?: boolean;
  onEdit(mode: SourceMonitorEdit, range: SourceMonitorRange): Promise<boolean>;
  onError(message: string): void;
  onReversePlay?(): void;
  buttons: readonly EditButtonSetting[];
  onPreparing(): void;
  onSettings(): void;
};

export interface NativeSourceTransportHandle extends ShuttlePlayer { place(mode: SourceMonitorEdit): boolean; inPoint(): Rational|null; keyAction(action: ActionId, repeat: boolean): boolean }
export const NativeSourceTransport = forwardRef<NativeSourceTransportHandle, Props>(function NativeSourceTransport(
  {media, fps: sourceFps, canFit, canPlaceEitherStream, buttons, onPreparing, onSettings, onEdit, onError, onReversePlay}, ref,
) {
  const [part,setPart]=useState<SourceMediaPart>('all');
  const [transport, setTransport] = useState(STOPPED);
  const reverse=useRef<{rate:number;ticket:number}|null>(null);
  const [reversing,setReversing]=useState(false);
  const cancelReverse=()=>{
    if (!reverse.current) return;
    cancelAnimationFrame(reverse.current.ticket);
    reverse.current=null;
    setReversing(false);
  };
  useEffect(()=>{
    setReversing(false);
    return ()=>{
      if (reverse.current) cancelAnimationFrame(reverse.current.ticket);
      reverse.current=null;
    };
  },[media]);
  const [range, setRange] = useState<{in: number | null; out: number | null}>({in:null,out:null});
  useEffect(() => {
    if (!media) { setTransport(STOPPED); return; }
    const sync = () => setTransport({
      at: media.currentTime,
      duration: Number.isFinite(media.duration) ? media.duration : 0,
      playing: !media.paused,
      muted: media.muted,
    });
    const events = ['timeupdate','durationchange','loadedmetadata','loadeddata','play','pause','ended','volumechange','seeked'];
    for (const event of events) media.addEventListener(event, sync);
    sync();
    return () => { for (const event of events) media.removeEventListener(event, sync); };
  }, [media]);

  const fps = timeNumber(sourceFps);
  const endFrame = Math.max(0, Math.ceil(transport.duration * fps) - 1);
  const frameAt = (seconds:number) => Math.min(endFrame, Math.max(0, Math.floor(seconds * fps + 0.0001)));
  const atFrame = frameAt(transport.at);
  const canSeek = !!media && transport.duration > 0;
  const seek = (frame: number) => {
    cancelReverse();
    if (media && canSeek) media.currentTime = Math.max(0, Math.min(endFrame, frame)) / fps;
  };
  const mark = (side: 'in' | 'out') => setRange(previous => {
    const frame = frameAt(media?.currentTime ?? transport.at);
    if (side === 'in') return { in:frame, out:previous.out !== null && previous.out < frame ? null : previous.out };
    return { in:previous.in !== null && previous.in > frame ? null : previous.in, out:frame };
  });
  const button = (label: string, icon: Parameters<typeof Icon>[0]['name'], invoke: () => void, disabled = false, pressed?: boolean, reason?: string, visibleLabel = false) =>
    <button type="button" className={`btn-ghost ${visibleLabel?'native-source-edit-button':'native-transport-icon'}`} aria-label={label} disabled={disabled} aria-pressed={pressed}
      data-steel-play={icon==='play'||icon==='pause'?true:undefined}
      aria-description={reason} data-tooltip={reason?(visibleLabel?reason:`${label} · ${reason}`):label} data-tooltip-live=""
      data-tooltip-side="top" onClick={event=>{
        // Keep the source monitor's playback shortcuts after a pointer click.
        // A keyboard click leaves focus on the button for native activation.
        if(visibleLabel&&event.detail>0)event.currentTarget.closest<HTMLElement>('.native-edit-source')?.focus({preventScroll:true});
        invoke();
      }}
      onKeyDown={visibleLabel?event=>{if(event.key===' ')event.stopPropagation();}:undefined}>
      <Icon name={icon} size={14} />{visibleLabel&&<span>{label}</span>}
    </button>;
  const preparing = (control: PreparingControl, label: string, icon: Parameters<typeof Icon>[0]['name']) =>
    <NativePreparingButton control={control} label={label} icon={icon} className="native-transport-icon" tipSide="above" onNotice={onPreparing} />;
  const stop=()=>{cancelReverse();media?.pause();};
  const seekBy=(delta:number)=>{if(media&&canSeek)seek(frameAt(media.currentTime)+delta);};
  const shuttle:ShuttlePlayer['shuttle']=(key,slow,maxRate)=>{
    if (!media || !canSeek) return;
    const next=shuttleAction({rate:reverse.current?.rate??media.playbackRate,playing:!!reverse.current||!media.paused,kHeld:false},key,slow,maxRate);
    if (next.kind!=='play') return;
    cancelReverse();
    if (next.rate>0) {
      media.playbackRate=next.rate;
      void media.play().catch(()=>undefined);
      return;
    }
    // Reverse HTML media by sampling while paused. Do not replace a seek still decoding.
    media.pause();
    const first=frameAt(media.currentTime),start=performance.now();
    if (!first) return;
    onReversePlay?.();
    setReversing(true);
    const playback={rate:next.rate,ticket:0};
    reverse.current=playback;
    let last=first;
    const tick=(now:number)=>{
      if (reverse.current!==playback) return;
      const frame=Math.max(0,first-Math.floor((now-start)*fps*Math.abs(playback.rate)/1000));
      if (frame!==last&&!media.seeking) {
        media.currentTime=frame/fps;
        last=frame;
        if (!frame) {cancelReverse();return;}
      }
      playback.ticket=requestAnimationFrame(tick);
    };
    playback.ticket=requestAnimationFrame(tick);
  };
  const place = (mode: SourceMonitorEdit) => {
    if (!canSeek || !media) return false;
    const inSeconds = frameSeconds(range.in ?? 0, sourceFps);
    const outSeconds = frameSeconds((range.out ?? endFrame) + 1, sourceFps);
    void onEdit(mode, { inSeconds, outSeconds, ...(range.in!==null&&range.out!==null?{marked:true}:{}), ...(part!=='all'?{part}:{}) }).then(ok => { if (ok) stop(); });
    return true;
  };
  const togglePlayback = () => {
    if (!media) return;
    if (reversing || !media.paused) {stop();return;}
    media.playbackRate=1;
    void media.play().catch(() => undefined);
  };
  const keyAction = (action: ActionId, repeat: boolean): boolean => {
    if (action==='go-start'||action==='go-end') {
      if (canSeek) seek(action==='go-start'?0:endFrame);
      return true;
    }
    if (action==='mark-clip') {
      if (canSeek) setRange({in:0,out:endFrame});
      return true;
    }
    if (!canSeek || !media) return false;
    const step=FRAME_STEPS[action];
    if (step !== undefined) {seek(frameAt(media.currentTime)+step);return true;}
    switch(action){
      case 'play-toggle': if(!repeat)togglePlayback(); return true;
      case 'mark-in': if (!repeat) mark('in'); return true;
      case 'mark-out': if (!repeat) mark('out'); return true;
      case 'go-in': if(range.in!==null)seek(range.in); return true;
      case 'go-out': if(range.out!==null)seek(range.out); return true;
      case 'clear-in': setRange(previous=>({...previous,in:null})); return true;
      case 'clear-out': setRange(previous=>({...previous,out:null})); return true;
      case 'clear-in-out': setRange({in:null,out:null}); return true;
      default: return false;
    }
  };
  useImperativeHandle(ref, () => ({ place,inPoint:()=>canSeek&&range.in!==null?frameSeconds(range.in,sourceFps):null,keyAction,seekBy,shuttle,stop }));
  const saveFrame = () => {
    if (!(media instanceof HTMLVideoElement) || !media.videoWidth || media.readyState < 2) return;
    const canvas = document.createElement('canvas');
    canvas.width = media.videoWidth;
    canvas.height = media.videoHeight;
    const context = canvas.getContext('2d');
    try {
      if (!context) throw new Error();
      context.drawImage(media, 0, 0);
      canvas.toBlob(blob => {
        if (!blob) { onError('素材のフレームを書き出せませんでした'); return; }
        downloadFrame(blob, 'source-' + atFrame + '.png');
      }, 'image/png');
    } catch {
      onError('素材のフレームを書き出せませんでした');
    }
  };
  const noSource='映像か音声を素材プレビューで開いてください。';
  const goInReason=!canSeek?noSource:range.in===null?'素材の開始点を設定してください。':undefined;
  const goOutReason=!canSeek?noSource:range.out===null?'素材の終了点を設定してください。':undefined;
  const controls: Record<string, ReactNode> = {
    'find-similar': preparing('source:find-similar','似た場面を探す','search'),
    marker: preparing('source:marker','マーカーを追加','message'),
    'mark-in': button('開始点を設定','range-start',() => mark('in'),!canSeek),
    'mark-out': button('終了点を設定','range-end',() => mark('out'),!canSeek),
    'go-in': button('開始点へ移動','go-range-start',() => seek(range.in ?? 0),!!goInReason,undefined,goInReason),
    'frame-back': button('1フレーム戻る','step-back',() => seek(atFrame - 1),!canSeek),
    play: button(transport.playing||reversing ? '素材を一時停止' : '素材を再生',transport.playing||reversing ? 'pause' : 'play',togglePlayback,!canSeek),
    'frame-forward': button('1フレーム進む','step-forward',() => seek(atFrame + 1),!canSeek),
    'go-out': button('終了点へ移動','go-range-end',() => seek(range.out ?? endFrame),!!goOutReason,undefined,goOutReason),
    insert: button('インサート','ripple',() => place('insert'),!canSeek,undefined,undefined,true),
    overwrite: button('上書き','film',() => place('overwrite'),!canSeek,undefined,undefined,true),
    'export-frame': button('フレームを書き出す','export',saveFrame,!(media instanceof HTMLVideoElement) || media.readyState < 2),
    proxy: preparing('source:proxy','軽い映像に切り替える','film'),
    mute: button(transport.muted ? 'ミュートを解除' : '素材プレビューをミュート',transport.muted ? 'mute' : 'volume',() => {
      if (media) media.muted = !media.muted;
    },!media,transport.muted),
    'edit-buttons': button('ボタンの並びを設定','plus',onSettings),
  };
  const shownOptions = SOURCE_OPTIONS.filter(([control]) => showPreparingControl(control));
  const shownButtons = buttons.filter(item => item.visible && showEditButton('source', item.id));
  const fitReason = !canFit ? 'プログラムの開始点と終了点を設定してください。'
    : range.in===null||range.out===null ? '素材の開始点と終了点を設定してください。' : undefined;

  return <div className="native-source-transport" onKeyDown={event => {
    if (event.key === 'Enter') event.stopPropagation();
  }}>
    {(canSeek || shownOptions.length > 0) && <div className="native-monitor-options" role="group" aria-label="素材プレビューの表示">
      {canSeek && (TrackTimecodeEntry ? <TrackTimecodeEntry frame={atFrame} fps={fps} endFrame={endFrame+1} onSeek={seek}>
        <output aria-label="素材の再生位置" data-steel-clock>{formatTimecode(atFrame,fps)}</output>
      </TrackTimecodeEntry> : <output aria-label="素材の再生位置" data-steel-clock>{formatTimecode(atFrame,fps)}</output>)}
      {canSeek && canPlaceEitherStream && <select aria-label="配置する素材の成分" value={part}
        onChange={event=>setPart(event.currentTarget.value as SourceMediaPart)}>
        <option value="all">映像と音声</option><option value="video">映像だけ</option><option value="audio">音声だけ</option>
      </select>}
      {shownOptions.map(([control, label, icon]) => <Fragment key={control}>{preparing(control, label, icon)}</Fragment>)}
      {canSeek && <output aria-label="素材の長さ">{formatTimecode(endFrame+1,fps)}</output>}
    </div>}
    <input type="range" aria-label="素材のシークバー" min={0} max={endFrame} value={atFrame} disabled={!canSeek}
      aria-valuetext={atFrame + ' コマ'}
      onChange={event => seek(Number(event.currentTarget.value))} />
    {(range.in !== null || range.out !== null) && <output className="native-source-marks" aria-label="素材の範囲">
      イン {range.in ?? '—'} · アウト {range.out ?? '—'}
    </output>}
    {shownButtons.length > 0 && <div className="native-transport-keys" role="group" aria-label="素材プレビューの操作">
      {shownButtons.map(({id}) => <Fragment key={id}>{controls[id]}</Fragment>)}
      {canSeek&&button('範囲の長さに合わせてインサート','ripple',()=>place('fit-insert'),!!fitReason,undefined,fitReason,true)}
      {canSeek&&button('範囲の長さに合わせて上書き','range-end',()=>place('fit-overwrite'),!!fitReason,undefined,fitReason,true)}
    </div>}
  </div>;
});
