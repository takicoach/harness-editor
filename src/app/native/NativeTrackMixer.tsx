import {useEffect,useRef} from 'react';
import type {AudioTrackMix,SequenceTrack} from '../../core/sequence/model';
import {DEFAULT_AUDIO_TRACK_MIX} from '../../core/sequence/audioTrackMix';
import type {AudioTrackPeak} from '../../preview/native/audioMixer';
import {peakToDb} from './audioMeterScale';
import {NumberField} from './NativeInspectorFields';

export function NativeTrackMixer({tracks,playing,solo,locked,blocked,soloDisabled,read,onMix,onEnabled,onSolo}: {
  tracks:readonly SequenceTrack[];
  playing:boolean;
  solo:ReadonlySet<string>;
  locked:ReadonlySet<string>;
  blocked:boolean;
  soloDisabled:boolean;
  read():ReadonlyMap<string,AudioTrackPeak> | null;
  onMix(id:string, change:Partial<AudioTrackMix>):Promise<boolean>;
  onEnabled(id:string,enabled:boolean):void;
  onSolo(id:string):void;
}) {
  const reader=useRef(read); reader.current=read;
  const meters=useRef(new Map<string,HTMLMeterElement>());
  useEffect(()=>{
    if (!playing) {
      for (const meter of meters.current.values()) meter.value=-60;
      return;
    }
    let id=0;
    const update=()=>{
      const levels=reader.current();
      for (const meter of meters.current.values()) {
        const peak=levels?.get(meter.dataset.track!)?.[meter.dataset.channel as keyof AudioTrackPeak] ?? 0;
        meter.value=Math.max(-60,Math.min(0,peakToDb(peak)));
      }
      id=requestAnimationFrame(update);
    };
    id=requestAnimationFrame(update);
    return ()=>cancelAnimationFrame(id);
  },[playing]);
  const audio=tracks.filter(track=>track.kind==='audio');
  return <section role="tabpanel" aria-label="ミキサー" id="native-panel-mixer" className="native-right-content native-track-mixer">
    {audio.map(track=>{
      const mix=track.mix??DEFAULT_AUDIO_TRACK_MIX;
      return <section key={track.id} className="native-track-mixer-strip" aria-label={track.name}>
        <h3>{track.name}</h3>
        <div className="native-track-mixer-meter">
          {(['left','right'] as const).map(channel=><meter key={channel} min={-60} max={0} value={-60}
            aria-label={channel==='left'?'左の音量':'右の音量'}
            data-track={track.id} data-channel={channel} ref={meter=>{
              const key=JSON.stringify([track.id,channel]);
              if (meter) meters.current.set(key,meter);
              else meters.current.delete(key);
            }}/>)}
        </div>
        <fieldset disabled={blocked||locked.has(track.id)}>
          <NumberField label="音量（dB）" value={mix.gainDb} min={-60} max={12} step={.5} onCommit={gainDb=>onMix(track.id,{gainDb})}/>
          <NumberField label="パン（%）" value={mix.pan*100} min={-100} max={100} onCommit={pan=>onMix(track.id,{pan:pan/100})}/>
          <button type="button" aria-pressed={!track.enabled} onClick={()=>onEnabled(track.id,!track.enabled)}>ミュート</button>
        </fieldset>
        <button type="button" aria-pressed={solo.has(track.id)} disabled={soloDisabled} onClick={()=>onSolo(track.id)}>ソロ</button>
      </section>;
    })}
    {!audio.length&&<p className="native-subtle">音声トラックがありません。</p>}
  </section>;
}
