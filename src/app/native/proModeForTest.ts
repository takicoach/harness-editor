// 試験用: プロモード（編集タブを出す。2026-11-29 段 4）を入れる。今ある配置・ボタンの記録は保つ。
// 0.9.0 から既定は「出す」（明示の切だけ隠れる）。記録の無い案件は仕上げで開く。編集タブを前提にした既存の試験は、下ごしらえ（localStorage を消した後）でこれを呼ぶ。
// 画面の記録（harness-native-view:*）が無い案件は、段 4 より前と同じく編集で開く（試験が自分で記録を置いた時はそれを使う）。
const KEY = 'sme-edit-style-v1';
const VIEW = 'harness-native-view:';
let patched = false;
export function enableProModeForTest(): void {
  let record: Record<string, unknown> = {};
  try { const raw = localStorage.getItem(KEY); if (raw) record = JSON.parse(raw) as Record<string, unknown>; } catch { record = {}; }
  localStorage.setItem(KEY, JSON.stringify({ v: 1, ...record, pro: true }));
  if (patched) return;
  patched = true;
  // jsdom の Storage は Node の Storage と別物なので、sessionStorage の実際の型の getItem を包む。
  const proto = Object.getPrototypeOf(sessionStorage) as Storage;
  const getItem = proto.getItem;
  proto.getItem = function (this: Storage, key: string) {
    const value = getItem.call(this, key);
    return value === null && typeof key === "string" && key.startsWith(VIEW) ? '{"mode":"edit"}' : value;
  };
}
