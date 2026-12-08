/**
 * FPS メーター（設定の「表示」→「FPS メーターを出す」で入れた時だけ出る、画面の右下の小さな箱）。
 * 毎コマは rAF の時刻を入れ物に足すだけ。数字は 4 回/秒に ref の textContent へ直接書き、React の state は使わない
 * （メーター自身が画面の描き直しを増やさないように）。中身の計算は fpsMeter.ts。
 */
import { useEffect, useRef } from 'react';
import { FrameWindow, formatFrameStats, frameStats, useFpsMeter } from './fpsMeter';

const UPDATE_MS = 250;
type Field = 'fps' | 'p95' | 'worst';

export function NativeFpsMeter() {
  const values = useRef<Partial<Record<Field, HTMLSpanElement | null>>>({});
  useEffect(() => {
    const window_ = new FrameWindow(1000);
    let last = Number.NaN, request = 0;
    const tick = (time: number) => { window_.push(time); last = time; request = requestAnimationFrame(tick); };
    request = requestAnimationFrame(tick);
    const timer = setInterval(() => {
      if (!Number.isFinite(last)) return;
      const text = formatFrameStats(frameStats(window_.deltas(last)));
      for (const field of ['fps', 'p95', 'worst'] as const) {
        const element = values.current[field];
        if (element && element.textContent !== text[field]) element.textContent = text[field];
      }
    }, UPDATE_MS);
    // 隠れている間は rAF が止まる。戻った最初のコマとの差を固まりに数えない。
    const visibility = () => { if (document.visibilityState === 'hidden') window_.reset(); };
    document.addEventListener('visibilitychange', visibility);
    return () => { cancelAnimationFrame(request); clearInterval(timer); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  const value = (field: Field) => <span className="fpsm-num" data-fps-value={field} ref={element => { values.current[field] = element; }}>–</span>;
  return <div className="fpsm" role="status" aria-live="off" aria-label="FPS メーター">
    <span className="fpsm-item">{value('fps')}<span className="fpsm-unit">fps</span></span>
    <span className="fpsm-item"><span className="fpsm-label">p95</span>{value('p95')}<span className="fpsm-unit">ms</span></span>
    <span className="fpsm-item"><span className="fpsm-label">最悪</span>{value('worst')}<span className="fpsm-unit">ms</span></span>
  </div>;
}

/** 設定が入の時だけメーターを置く。 */
export function NativeFpsMeterSlot() {
  return useFpsMeter() ? <NativeFpsMeter /> : null;
}
