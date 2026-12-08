// src/app/native/NativeAudioMeter.tsx
import { useEffect, useRef, useState } from 'react';
import type { StereoPeak } from '../../preview/native/audioTransport';
import { METER_LABELS, holdPeak, isClipped, meterFraction, peakToDb, type PeakHold } from './audioMeterScale';

interface Props {
  /** 再生中か。止まっている間は棒と最大値の線を出さず、読み口も呼ばない（設計 §7・§13-6）。 */
  playing: boolean;
  /** 今の左右の最大値（振幅。1 = 0 dBFS）。再生の部品が無ければ null。再生中に毎コマ呼ぶ。 */
  read(): StereoPeak | null;
}
const CHANNELS = [{ key: 'left', name: '左' }, { key: 'right', name: '右' }] as const;

/**
 * 追加の編集配置の編集タブの音声メーター（設計 §3・§7・§13-3・§13-6）。タイムラインのスクロールする領域の右隣に置く。
 * 棒と最大値の線はこの部品の中の要素へ直接書く（毎コマ React の描き直しを起こさない）。振り切れの印だけが状態を持つ。
 * 数字は棒の右に置く。振り切れの印の個数と操作は下の実装で決める。
 */
export function NativeAudioMeter({ playing, read }: Props) {
  const reader = useRef(read); reader.current = read;
  const covers = useRef<(HTMLDivElement | null)[]>([null, null]), lines = useRef<(HTMLDivElement | null)[]>([null, null]);
  const [clipped, setClipped] = useState<readonly [boolean, boolean]>([false, false]);
  const clippedNow = useRef(clipped); clippedNow.current = clipped;
  useEffect(() => {
    // 最後に書いた値。同じ値なら DOM へ書かない（毎コマの style・data 属性の書き込みを避ける）
    const written = { height: ['100%', '100%'], shown: ['false', 'false'], bottom: ['', ''] };
    const clear = () => {
      covers.current.forEach((cover, index) => { if (cover) { cover.style.height = '100%'; written.height[index] = '100%'; } });
      lines.current.forEach((line, index) => { if (line) { line.dataset.shown = 'false'; written.shown[index] = 'false'; } });
    };
    clear();
    if (!playing) return;
    const holds: (PeakHold | null)[] = [null, null];
    let handle = 0;
    const tick = (now: number) => {
      const levels = reader.current();
      if (levels) {
        const peaks = [levels.left, levels.right] as const;
        peaks.forEach((peak, index) => {
          const db = peakToDb(peak), hold = holdPeak(holds[index] ?? null, db, now), held = meterFraction(hold.db);
          holds[index] = hold;
          const cover = covers.current[index], line = lines.current[index];
          const height = `${(1 - meterFraction(db)) * 100}%`, shown = held > 0 ? 'true' : 'false', bottom = `calc(${held * 100}% - 1px)`;
          if (cover && written.height[index] !== height) { cover.style.height = height; written.height[index] = height; }
          if (line && written.shown[index] !== shown) { line.dataset.shown = shown; written.shown[index] = shown; }
          if (line && written.bottom[index] !== bottom) { line.style.bottom = bottom; written.bottom[index] = bottom; }
        });
        const hit = [isClipped(peaks[0]), isClipped(peaks[1])] as const;
        if ((hit[0] && !clippedNow.current[0]) || (hit[1] && !clippedNow.current[1])) setClipped(current => [current[0] || hit[0], current[1] || hit[1]]);
      } else {
        // 再生中でも値が無いコマ（プレビューの作り直し中など）は、止まっている時と同じ表示にする。最大値の保持も捨てる。
        holds[0] = holds[1] = null;
        clear();
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(handle); clear(); };
  }, [playing]);
  return <div className="native-audio-meter" role="group" aria-label="音声メーター" data-playing={playing ? 'true' : 'false'}>
    {CHANNELS.map((channel, index) => <button key={`clip-${channel.key}`} type="button" className="native-audio-meter-clip" data-channel={channel.key} data-clipped={clipped[index] ? 'true' : 'false'}
      aria-label={clipped[index] ? `${channel.name}の振り切れの印を消す` : `${channel.name}の振り切れの印（点いていない）`} aria-disabled={clipped[index] ? undefined : true} title="振り切れの印（押すと消える）"
      onClick={event => { setClipped(current => index === 0 ? [false, current[1]] : [current[0], false]); if (event.detail > 0) event.currentTarget.blur(); }}/>)}
    {CHANNELS.map((channel, index) => <div key={`bar-${channel.key}`} className="native-audio-meter-bar" data-channel={channel.key}>
      <div className="native-audio-meter-cover" ref={element => { covers.current[index] = element; }}/>
      <div className="native-audio-meter-peak" ref={element => { lines.current[index] = element; }}/>
    </div>)}
    {/* 数字は棒の右（未決 U2 の仮の値）。並びは CSS の列で決め、要素の順も左から右にそろえる */}
    <div className="native-audio-meter-scale" aria-hidden="true">
      {METER_LABELS.map(label => <span key={label.text} style={{ bottom: `${label.fraction * 100}%` }}>{label.text}</span>)}
    </div>
  </div>;
}
