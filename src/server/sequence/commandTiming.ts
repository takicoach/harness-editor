/**
 * 編集コマンド 1 回のサーバー側の工程時間（ms）。`/command` の応答に `Server-Timing` ヘッダとして載せ、
 * ブラウザ側の工程（送信・受信・反映・描画）と実行 ID で突き合わせる。
 * 本文は変えない。計測が無効でも応答は同じ。
 */
export interface CommandTiming {
  /** 保存ファイルの読み直しと内容ハッシュ（SequenceStore.peek）。 */
  read?: number;
  /** 純関数の適用と Undo 積み（SequenceSession.execute）。 */
  apply?: number;
  /** 応答用の文書の複製（SequenceService.state）。 */
  state?: number;
  /** 応答 JSON の文字列化。 */
  serialize?: number;
  /** 要求本文（JSON）の受信と解析。 */
  body?: number;
  /** POST の受付（本文の読み取り開始）から応答ヘッダの送出まで。他の工程の和との差が、経路の受付・検証・待ちの時間。 */
  total?: number;
}
export const COMMAND_TIMING_KEYS = ['read', 'apply', 'state', 'serialize', 'body', 'total'] as const;

/** 工程名ごとに `name;dur=ms`（小数 1 桁）。Server-Timing の標準の形で、ブラウザは Performance API からも読める。 */
export function serverTimingHeader(timing: CommandTiming): string {
  return COMMAND_TIMING_KEYS.filter(key => typeof timing[key] === 'number' && Number.isFinite(timing[key]))
    .map(key => `${key};dur=${(timing[key] as number).toFixed(1)}`).join(', ');
}
/** `Server-Timing` ヘッダを工程名→ms に戻す（ブラウザ側の記録用）。知らない工程名は無視する。 */
export function parseServerTiming(header: string | null | undefined): CommandTiming {
  const timing: CommandTiming = {};
  if (!header) return timing;
  for (const part of header.split(',')) {
    const [name = '', ...params] = part.trim().split(';').map(s => s.trim());
    if (!(COMMAND_TIMING_KEYS as readonly string[]).includes(name)) continue;
    const dur = params.find(p => p.startsWith('dur='));
    const value = dur ? Number(dur.slice(4)) : NaN;
    if (Number.isFinite(value)) timing[name as keyof CommandTiming] = value;
  }
  return timing;
}
/** fn の所要を timing[key] に足す（同じ工程が複数回なら合計）。 */
export function timed<T>(timing: CommandTiming | undefined, key: keyof CommandTiming, fn: () => T): T {
  if (!timing) return fn();
  const started = performance.now();
  try { return fn(); }
  finally { timing[key] = (timing[key] ?? 0) + (performance.now() - started); }
}
