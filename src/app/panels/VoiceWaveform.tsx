import { useEffect, useRef } from 'react';

/** 小さな声でも揺れが見えるよう、振れ幅を広げて描く（端で切る）。 */
const GAIN = 3;

/** 録音中のマイクの音の波形。黙っていれば平ら、話せば揺れる（声が入っているかを目で確かめる）。 */
export function VoiceWaveform({ analyser }: { analyser: AnalyserNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current, context = element?.getContext('2d');
    if (!element || !context) return;
    const ratio = window.devicePixelRatio || 1;
    const samples = new Uint8Array(analyser.fftSize);
    let frame = 0;
    const draw = () => {
      analyser.getByteTimeDomainData(samples);
      // 幅は端末の欄の広さで変わる（CSS で伸び縮み）。描く解像度を表示の大きさに合わせる。
      const width = Math.max(1, Math.round(element.clientWidth * ratio)), height = Math.max(1, Math.round(element.clientHeight * ratio));
      if (element.width !== width || element.height !== height) { element.width = width; element.height = height; }
      context.clearRect(0, 0, width, height);
      context.strokeStyle = getComputedStyle(element).color;
      context.lineWidth = 1.5 * ratio;
      context.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const level = Math.max(-1, Math.min(1, ((samples[i]! - 128) / 128) * GAIN));
        const x = (i / (samples.length - 1)) * width, y = height / 2 - level * (height / 2 - context.lineWidth);
        if (i === 0) context.moveTo(x, y); else context.lineTo(x, y);
      }
      context.stroke();
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [analyser]);
  return <canvas ref={canvas} className="voice-note-wave" role="img" aria-label="マイクの音の波形" />;
}
