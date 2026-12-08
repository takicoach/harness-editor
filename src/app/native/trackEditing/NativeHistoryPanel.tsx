import type { NativeHistoryPanelProps } from '../trackPanelProps';
import { historyRows } from './historyLabels';
import './native-track-panels.css';

/** Track 配置の左下「ヒストリー」。行を押すと、その時点まで元に戻す／やり直す。 */
export function NativeHistoryPanel({ history, disabled, failed, onRetry, onJump }: NativeHistoryPanelProps) {
  const rows = historyRows(history);
  return <div className="native-pp" id="native-panel-history" role="tabpanel" aria-label="ヒストリー" aria-busy={!history&&!failed}>
    {failed?<div className="native-library-hint" role="alert">
      <p>ヒストリーを読み込めませんでした。</p>
      <button type="button" className="btn-secondary" onClick={onRetry}>もう一度読み込む</button>
    </div>:<ol className="native-pp-list native-history-list" aria-label="操作の履歴">
      {rows.map(row => <li key={row.index} className="native-pp-row native-history-row" data-state={row.state}>
        <button type="button" className="native-pp-row-button" aria-current={row.state === 'current' ? 'step' : undefined} disabled={disabled}
          onClick={() => { if (row.state !== 'current') onJump(row.index); }}>
          <span className="native-history-label">{row.label}</span>
        </button>
      </li>)}
    </ol>}
  </div>;
}
