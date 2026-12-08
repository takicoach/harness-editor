/**
 * 「AI の準備」のダイアログ（計画 B2a Task 3）。読み続ける hook（useAiSetup）と中身（AiSetupPanel）をつなぐ。
 * 開いている（描かれている）間だけ状態を読む。閉じても導入・ログインはサーバーで続く。
 * 「編集を始める」でログインできた方の AI を AI タブの選択（AI_TOOL_STORAGE_KEY）に保存してから onFinish。
 * ダイアログの作りは HelpModal に合わせる（重ねの面・Esc・Tab を中に閉じ込める）。
 * 開く場所（AI タブの狭い列）の祖先に重ねの位置を縛る指定があっても画面全体に重なるよう、body の直下へ描く。
 */
import { Icon } from '../Icon';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { AI_TOOL_STORAGE_KEY } from '../panels/aiToolSwitcher';
import { useFocusTrap } from '../useFocusTrap';
import { preferredTool, SETUP_TEXT } from './aiSetupModel';
import { AiSetupPanel } from './AiSetupPanel';
import { useAiSetup } from './useAiSetup';

export interface AiSetupDialogProps {
  /**
   * 'dialog'（既定）: AI タブ・ホームの入口から開く普通のダイアログ。
   * 'first-run': 初めて起動した時にホームの上へ出す全画面（計画 B2b）。後ろを透かさず、見出しの上に「はじめに」の 1 行を出す。
   * ✕ と外側のクリックでは閉じない（「あとでやる」と Esc で閉じる）。全画面には「外側」が見えず、押し間違いで消えると
   * 記録が付いて二度と自動では出ないため。
   */
  variant?: 'dialog' | 'first-run';
  /** Esc・「あとでやる」・✕・外側のクリック（first-run は Esc と「あとでやる」だけ）。 */
  onClose(): void;
  /** 「編集を始める」（選ぶ AI を保存した後）。 */
  onFinish(): void;
}

function readStoredTool(): AiToolId | null {
  try {
    const value = localStorage.getItem(AI_TOOL_STORAGE_KEY);
    return isAiToolId(value) ? value : null;
  } catch {
    return null;
  }
}

export function AiSetupDialog({ variant = 'dialog', onClose, onFinish }: AiSetupDialogProps) {
  const firstRun = variant === 'first-run';
  const setup = useAiSetup(true);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  // 開いた時に入力の先をダイアログへ移す（AI タブの端末に残ったままだと、打った文字が裏の AI へ入ってしまう）。
  useEffect(() => { dialogRef.current?.focus(); }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      // 日本語の変換を取り消す Esc で閉じない。
      if (e.key === 'Escape' && !e.isComposing) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function finish(): void {
    const tool = setup.status ? preferredTool(setup.status, readStoredTool()) : null;
    if (tool !== null) {
      // 保存できない環境（プライベートな窓など）でも、画面は先へ進める（AI タブが今までどおり選ぶ）。
      try { localStorage.setItem(AI_TOOL_STORAGE_KEY, tool); } catch { /* 選択を覚えられないだけ */ }
    }
    onFinish();
  }

  return createPortal(
    <div className={firstRun ? 'ai-setup-overlay ai-setup-overlay--first-run' : 'ai-setup-overlay'} onClick={firstRun ? undefined : onClose}>
      <div ref={dialogRef} className="ai-setup-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        data-testid="ai-setup-dialog" onClick={(e) => e.stopPropagation()}>
        {!firstRun && <button type="button" className="help-close ai-setup-close" aria-label="閉じる" data-tooltip="閉じる" onClick={onClose}><Icon name="x" /></button>}
        <AiSetupPanel
          view={setup.view} error={setup.error} titleId={titleId} eyebrow={firstRun ? SETUP_TEXT.firstRunEyebrow : undefined}
          onRun={() => void setup.run()} onRetry={(id) => void setup.retry(id)} onNext={setup.next} onFinish={finish}
          onLogin={(tool) => void setup.login(tool)} onCancelLogin={(tool) => void setup.cancelLogin(tool)} onSkip={onClose}
        />
      </div>
    </div>,
    document.body,
  );
}
