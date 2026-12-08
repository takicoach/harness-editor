import { Icon } from '../Icon';

/**
 * 初めて編集タブを開いた時に 1 回だけ出す案内の帯（2026-11-29 段 4。0.9.0 で編集タブは既定で出る。旧い配置の案内 NativeEditStyleIntro の置き換え）。
 * ダイアログにしない・フォーカスを奪わない（出ている間もキー操作をそのまま効かせる）。
 */
export function NativeProModeIntro({ onHelp, onClose }: { onHelp(): void; onClose(): void }) {
  return <section className="native-edit-style-intro" aria-label="編集タブの案内">
    <div className="native-edit-style-intro-text">
      <strong>トラックで編集する編集タブです</strong>
      <small>トラックに並べて切る、トラック型の並びとキーの画面です。使わない時は 設定 → 編集タブを出す で隠せます。</small>
    </div>
    <div className="native-edit-style-intro-actions">
      <button type="button" className="btn-secondary" onClick={() => { onHelp(); onClose(); }}>使い方を見る</button>
      <button type="button" className="btn-ghost native-header-icon" aria-label="案内を閉じる" onClick={onClose}><Icon name="x" /></button>
    </div>
  </section>;
}
