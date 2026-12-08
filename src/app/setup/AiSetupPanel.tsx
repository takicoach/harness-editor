/**
 * 「AI の準備」の中身（計画 B2a Task 3）。props は見せ方（aiSetupModel の SetupView）と操作だけで、通信しない。
 * 置き場所（初回の自動表示・AI タブのダイアログ・設定画面）に左右されないよう、ダイアログの枠は持たない。
 * 印は色だけに頼らない（✓・…・! の文字も出す）。状態の変化は aria-live="polite" で読み上げる。
 */
import type { ReactNode } from 'react';
import { Icon } from '../Icon';
import type { SetupItemId } from '../../shared/aiSetup';
import type { AiToolId } from '../../shared/aiToolId';
import { SETUP_TEXT, type RowTone, type SetupView } from './aiSetupModel';
import './ai-setup.css';

export interface AiSetupPanelProps {
  view: SetupView;
  /** 通信の失敗・ログインを始められなかった理由など（無ければ null）。 */
  error: string | null;
  onRun(): void;
  onRetry(id: SetupItemId): void;
  onNext(): void;
  onFinish(): void;
  onLogin(tool: AiToolId): void;
  onCancelLogin(tool: AiToolId): void;
  onSkip(): void;
  /** 見出しの id（ダイアログの aria-labelledby から指す）。 */
  titleId?: string;
  /** 見出しの上に出す小さな 1 行（初回の全画面の「はじめに、AI の準備をします」）。 */
  eyebrow?: string;
}

/** 行の頭の印（束 A O4: 文字の記号ではなく印）。待ちは空の丸のまま。 */
const MARKS: Record<RowTone, ReactNode> = { ok: <Icon name="check" size={12} strokeWidth={2.4} />, wait: '○', run: <Icon name="loader" size={12} />, fail: <Icon name="x" size={12} strokeWidth={2.4} /> };

function Mark({ tone }: { tone: RowTone }) {
  return <span className="ai-setup-mark" data-tone={tone} aria-hidden="true">{MARKS[tone]}</span>;
}

export function AiSetupPanel({ view, error, onRun, onRetry, onNext, onFinish, onLogin, onCancelLogin, onSkip, titleId, eyebrow }: AiSetupPanelProps) {
  const onPrimary = view.primary.action === 'run' ? onRun : view.primary.action === 'next' ? onNext : onFinish;
  return (
    <div className="ai-setup" data-step={view.step}>
      {eyebrow !== undefined && <p className="ai-setup-eyebrow">{eyebrow}</p>}
      <h2 className="ai-setup-title" id={titleId}>{view.title}</h2>
      <p className="ai-setup-lead">{view.lead}</p>
      <div className="ai-setup-lists" aria-live="polite">
        {view.rows.length > 0 && (
          <ul className="ai-setup-rows">
            {view.rows.map(row => (
              <li key={row.id} className="ai-setup-row" data-tone={row.tone}>
                <Mark tone={row.tone} />
                <span className="ai-setup-name">{row.name}</span>
                <span className="ai-setup-state">{row.text}</span>
                {row.canRetry && (
                  <button type="button" className="btn btn-secondary ai-setup-row-btn" onClick={() => onRetry(row.id)}>{SETUP_TEXT.retry}</button>
                )}
                {row.detail !== null && <span className="ai-setup-detail">{row.detail}</span>}
              </li>
            ))}
          </ul>
        )}
        {view.loginRows.length > 0 && (
          <ul className="ai-setup-rows">
            {view.loginRows.map(row => (
              <li key={row.tool} className="ai-setup-row" data-tone={row.tone}>
                <Mark tone={row.tone} />
                <span className="ai-setup-name">{row.name}</span>
                <span className="ai-setup-state">{row.text}</span>
                {row.canLogin && (
                  <button type="button" className="btn btn-secondary ai-setup-row-btn" onClick={() => onLogin(row.tool)}>{SETUP_TEXT.login}</button>
                )}
                {row.canInstall && (
                  <button type="button" className="btn btn-secondary ai-setup-row-btn" onClick={() => onRetry(row.tool)}>{SETUP_TEXT.install}</button>
                )}
                {row.tone === 'run' && (
                  <span className="ai-setup-waiting">
                    {/* URL は合言葉を含むので、画面に文字としては出さずリンクにだけ持たせる。 */}
                    {row.url !== null && <a className="ai-setup-link" href={row.url} target="_blank" rel="noreferrer">{SETUP_TEXT.browserLink}</a>}
                    <button type="button" className="btn btn-ghost ai-setup-row-btn" onClick={() => onCancelLogin(row.tool)}>{SETUP_TEXT.cancelLogin}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {error !== null && <p className="ai-setup-error" role="alert">{error}</p>}
      <div className="ai-setup-actions">
        {view.canSkip && <button type="button" className="btn btn-ghost" onClick={onSkip}>{SETUP_TEXT.skip}</button>}
        <button type="button" className="btn btn-primary" disabled={!view.primary.enabled} onClick={onPrimary}>{view.primary.label}</button>
      </div>
      {view.hint !== null && <p className="ai-setup-hint">{view.hint}</p>}
    </div>
  );
}
