export function dropFrameCount(fps: number): 0 | 2 | 4 {
  if (fps === 30000 / 1001 || fps === 29.97) return 2;
  if (fps === 60000 / 1001 || fps === 59.94) return 4;
  return 0;
}

/** Frame-count timecode. Drop-frame only skips labels, never media frames. */
export function formatTimecode(frame: number, fps: number, dropFrame = false): string {
  const rate = Math.max(1, Math.round(fps));
  const drop = dropFrame ? dropFrameCount(fps) : 0;
  let value = Math.max(0, Math.round(frame));
  if (drop) {
    const minute = rate * 60 - drop, tenMinutes = rate * 600 - 9 * drop;
    const remaining = value % tenMinutes;
    value += drop * (9 * Math.floor(value / tenMinutes) + Math.max(0, Math.floor((remaining - drop) / minute)));
  }
  const seconds = Math.floor(value / rate);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':')
    + (drop ? ';' : ':') + String(value % rate).padStart(Math.max(2, String(rate - 1).length), '0');
}

export function parseTimecode(value: string, fps: number, dropFrame = false): number | null {
  if (!Number.isFinite(fps) || fps <= 0) return null;
  const text = value.trim();
  const semicolon = text.includes(';');
  const drop = dropFrame ? dropFrameCount(fps) : 0;
  const code = (semicolon ? /^(\d+)[:;](\d+)[:;](\d+);(\d+)$/ : /^(\d+):(\d+):(\d+):(\d+)$/).exec(text);
  let frame: number;
  if (semicolon && (!drop || !code)) return null;
  if (code) {
    const [,h,m,s,f] = code.map(Number) as [number,number,number,number,number];
    const rate = Math.max(1, Math.round(fps)), minutes = h * 60 + m;
    if (m >= 60 || s >= 60 || f >= rate || m % 10 !== 0 && s === 0 && f < drop) return null;
    frame = (minutes * 60 + s) * rate + f - drop * (minutes - Math.floor(minutes / 10));
  } else if (/^\d+f$/i.test(text)) frame = Number(text.slice(0, -1));
  else if (/^\d+(?:\.\d+)?$/.test(text)) frame = Math.round(Number(text) * fps);
  else {
    const parts = text.split(':');
    if ((parts.length === 2 || parts.length === 3)
      && parts.slice(0, -1).every((part) => /^\d+$/.test(part))
      && /^\d+(?:\.\d+)?$/.test(parts.at(-1) ?? '')) {
      const numbers = parts.map(Number);
      if (numbers.at(-1)! >= 60 || (parts.length === 3 && numbers[1]! >= 60)) return null;
      frame = Math.round(numbers.reduce((total, part) => total * 60 + part, 0) * fps);
    } else return null;
  }
  return Number.isSafeInteger(frame) && frame >= 0 ? frame : null;
}
