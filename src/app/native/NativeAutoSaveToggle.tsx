// src/app/native/NativeAutoSaveToggle.tsx
interface Props { checked: boolean; onChange(next: boolean): void; disabled?: boolean }

/**
 * 自動保存の切替（添削 F16・第 2 ラウンド B「押すと伸びて弾む」）。押している間つまみが横に伸び、離すと少し行き過ぎて戻る。
 * ラベル「自動保存 入／切」は上下に入れ替わる。動きは CSS だけ（native.css の .native-autosave-*）で、
 * prefers-reduced-motion とアプリの「動きを減らす」で止める。
 * role="switch" のボタンなので Space と Enter で切り替わる。アクセシブル名は「自動保存」、入か切かは aria-checked。
 */
export function NativeAutoSaveToggle({ checked, onChange, disabled = false }: Props) {
  return <button type="button" role="switch" aria-checked={checked} aria-label="自動保存" className="native-autosave"
    title={checked ? '自動保存: 入（押すと切）' : '自動保存: 切（押すと入）'} disabled={disabled} onClick={() => { if (!disabled) onChange(!checked); }}>
    <span className="native-autosave-track" aria-hidden="true"><span className="native-autosave-knob" /></span>
    <span className="native-autosave-label" aria-hidden="true"><span data-on>自動保存 入</span><span data-off>自動保存 切</span></span>
  </button>;
}
