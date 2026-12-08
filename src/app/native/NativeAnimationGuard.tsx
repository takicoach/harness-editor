import { Icon } from '../Icon';
import { useDialogEscape } from '../useDialogEscape';
/**
 * 移る先の部品が今の動きを描けないときに出す 2 択。
 * 「保持して中止」は何もしない。「解除して変更」は動きの解除とスタイル変更を 1 コマンドにまとめ、
 * 元に戻すが 1 回で効く。どちらも選ばずに閉じたときは「中止」と同じ扱いにする。
 */
export interface AnimationGuardRequest {
  title: string;
  detail: string;
  keepLabel: string;
  clearLabel: string;
  onKeep(): void;
  onClear(): void;
}

export function NativeAnimationGuard({ request, onDismiss }: { request: AnimationGuardRequest | null; onDismiss(): void }) {
  useDialogEscape(() => { if (request) { onDismiss(); request.onKeep(); } }, !!request, true);
  if (!request) return null;
  const keep = () => { onDismiss(); request.onKeep(); };
  const clear = () => { onDismiss(); request.onClear(); };
  return <div role="alertdialog" aria-label={request.title} className="native-animation-guard">
    <button type="button" aria-label="動きの確認を閉じる" data-tooltip="閉じる" onClick={keep}><Icon name="x" /></button>
    <p>{request.detail}</p>
    <div className="native-animation-guard-actions">
      <button type="button" onClick={keep}>{request.keepLabel}</button>
      <button type="button" onClick={clear}>{request.clearLabel}</button>
    </div>
  </div>;
}
