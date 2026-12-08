/** 合言葉の通った harness-editor コマンドが最後に来た時刻（「AI が使えるか」の判定に使う）。依存を持たない小さな置き場。 */
let lastSeen: number | null = null;
export function noteCliSeen(now: number = Date.now()): void { lastSeen = now; }
export function cliLastSeen(): number | null { return lastSeen; }
export function resetCliSeen(): void { lastSeen = null; }
