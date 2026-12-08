import type { NativeInfoPanelProps } from '../trackPanelProps';
import { clipInfoRows, sequenceInfoRows, type InfoRow } from './infoRows';
import './native-track-panels.css';

const List = ({ label, rows }: { label: string; rows: InfoRow[] }) => <dl className="native-info-list" aria-label={label}>
  {rows.map(row => <div className="native-pp-row native-info-row" key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
</dl>;

/** Track 配置の左下「情報」。選んだクリップと、再生位置・シーケンスの大きさ。 */
export function NativeInfoPanel({ document, selected, frame }: NativeInfoPanelProps) {
  const clip = clipInfoRows(document, selected);
  return <div className="native-pp" id="native-panel-info" role="tabpanel" aria-label="情報">
    {clip.length ? <List label="選んだクリップ" rows={clip} /> : <p className="native-pp-empty">クリップを選ぶと、ここに情報が出ます。</p>}
    <List label="シーケンス" rows={sequenceInfoRows(document, frame)} />
  </div>;
}
