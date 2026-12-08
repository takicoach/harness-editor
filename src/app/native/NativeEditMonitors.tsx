import { useCallback, useEffect, useState, type ReactNode, type Ref, type MutableRefObject, type KeyboardEvent, type MouseEvent } from 'react';
import { Icon } from '../Icon';
import { TaskProgress } from '../components/TaskProgress';
import type { SequenceAsset } from '../../core/sequence/model';
import { sequenceAssetUrl } from '../../shared/sequenceAssetUrl';
import { NativeSegmented } from './NativeSegmented';
import { NativeSourceTransport, type NativeSourceTransportHandle } from './NativeSourceTransport';
import type { Rational } from '../../core/sequence/time';
import type { SourceMonitorEdit, SourceMonitorRange } from './editing/sourceMonitorEdits';
import type { EditButtonSetting } from '../layout/editButtonLayout';

export type EditMonitor = 'program' | 'source';

const TABS = [
  { value: 'program', label: 'プログラム', controls: 'native-edit-program' },
  { value: 'source', label: '素材プレビュー', controls: 'native-edit-source' },
] as const;

type Source = {
  projectId: string;
  asset?: SequenceAsset;
  media: MutableRefObject<HTMLMediaElement | null>;
  match?: {seconds:number};
  onPlay(): void;
  onClose(): void;
};
type Props = {
  enabled?: boolean;
  compact?: boolean;
  active?: EditMonitor;
  onChange?(monitor: EditMonitor): void;
  source?: Source;
  loading?: boolean;
  onSourceContextMenu?(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, monitor: HTMLElement): void;
  transport?: { editRef?: Ref<NativeSourceTransportHandle>; buttons: readonly EditButtonSetting[]; fps: Rational; canFit?: boolean; onPreparing(): void; onSettings(): void; onEdit(mode: SourceMonitorEdit, range: SourceMonitorRange): Promise<boolean>; onError(message: string): void };
  children: ReactNode;
};

export function NativeEditMonitors({enabled, compact, active = 'program', onChange, source, loading, onSourceContextMenu, transport, children}: Props) {
  const tabs = enabled && compact;
  const preview = source?.asset;
  const url = source && preview ? sequenceAssetUrl(source.projectId, preview.id) : undefined;
  const media = source?.media;
  const [mediaElement, setMediaElement] = useState<HTMLMediaElement | null>(null);
  const bindMedia = useCallback((element: HTMLMediaElement | null) => {
    setMediaElement(element);
    if (!media) return;
    if (!element) media.current?.pause();
    media.current = element;
  }, [media]);
  const match=source?.match;
  useEffect(()=>{
    const element=media?.current;
    if (!match || !element) return;
    const seek=()=>{element.currentTime=match.seconds;};
    if (element.readyState>=1) {seek();return;}
    element.addEventListener('loadedmetadata',seek,{once:true});
    return ()=>element.removeEventListener('loadedmetadata',seek);
  },[match,media]);
  const sourceFps = preview?.streams.find(stream => stream.kind === 'video')?.frameRate;
  const sourceHidden = tabs && active !== 'source';
  const programHidden = tabs && active !== 'program';
  const openSourceMenu = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, monitor: HTMLElement) => {
    if (!sourceHidden && !loading && transport && preview?.kind === 'media' &&
      mediaElement && Number.isFinite(mediaElement.duration) && mediaElement.duration > 0) onSourceContextMenu?.(event, monitor);
  };
  return <div className="native-edit-monitors" data-compact={tabs ? 'true' : undefined}>
    {tabs && <NativeSegmented className="native-edit-monitor-tabs" role="tablist" label="プレビューの切り替え"
      items={TABS} value={active} onChange={onChange ?? (() => undefined)} disabled={loading}/>}
    {enabled && <section className="native-edit-source" id="native-edit-source" aria-label="素材プレビュー"
      role={tabs ? 'tabpanel' : undefined} data-hidden={sourceHidden ? 'true' : undefined} aria-hidden={sourceHidden || undefined}
      tabIndex={sourceHidden?undefined:transport&&preview?.kind==='media'?0:-1}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.repeat ||
          event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openSourceMenu(event, event.currentTarget);
      }}>
      <div className="native-panel-heading">
        <span data-monitor-title="source">素材プレビュー</span>
        {preview && <button type="button" className="btn-ghost native-header-icon" aria-label="素材プレビューを閉じる" onClick={source?.onClose}><Icon name="x"/></button>}
      </div>
      <div className="native-edit-source-content" onClick={transport && preview?.kind==='media' ? event=>event.currentTarget.parentElement?.focus({preventScroll:true}) : undefined}
        onContextMenu={event => {
          const monitor = event.currentTarget.parentElement;
          if (monitor) openSourceMenu(event, monitor);
        }}>
        {loading ? <TaskProgress label="素材を読み込んでいます…" compact/>
          : !preview ? <p>素材一覧の動画・音声・画像をダブルクリックすると、ここで確認できます。</p>
          : preview.kind === 'image' ? <img key={url} src={url} alt={preview.name}/>
          : preview.streams.some(stream => stream.kind === 'video')
            ? <video key={url} ref={bindMedia} controls={!transport} playsInline preload="metadata" src={url} aria-label={preview.name} onPlay={source?.onPlay}/>
            : <audio key={url} ref={bindMedia} controls={!transport} preload="metadata" src={url} aria-label={preview.name} onPlay={source?.onPlay}/>}
      </div>
      {transport && <NativeSourceTransport ref={transport.editRef} key={preview?.id} media={mediaElement} buttons={transport.buttons}
        fps={sourceFps ?? transport.fps} canFit={transport.canFit} onReversePlay={source?.onPlay}
        canPlaceEitherStream={!!preview?.streams.some(stream=>stream.kind==='video') && !!preview?.streams.some(stream=>stream.kind==='audio')} onPreparing={transport.onPreparing} onSettings={transport.onSettings} onEdit={transport.onEdit} onError={transport.onError} />}
      {preview && <div className="native-edit-source-name" title={preview.name}>{preview.name}</div>}
    </section>}
    <div className="native-edit-program" id={enabled ? 'native-edit-program' : undefined} role={tabs ? 'tabpanel' : undefined}
      tabIndex={enabled&&!programHidden?-1:undefined} aria-label={tabs ? 'プログラム' : undefined} data-hidden={programHidden ? 'true' : undefined} aria-hidden={programHidden || undefined}>
      {children}
    </div>
  </div>;
}
