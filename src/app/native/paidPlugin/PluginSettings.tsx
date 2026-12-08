import { usePaidPlugins } from './usePaidPlugins';
import '../../offer/paid-offer.css';

const stateLabel = {
  active: '動いています',
  incompatible: 'この版のアプリでは動かせません',
  inactive: '使っていません',
} as const;

export function PluginSettings({ beforeRestart }: { beforeRestart?: () => Promise<boolean> }) {
  const { list, working, error, act } = usePaidPlugins();
  if (!list?.available || (!list.management && list.installed.length === 0)) return null;

  return <section aria-label="プラグイン">
    <h3>プラグイン</h3>
    {list.installed.map(({ id, name, version, state, previousVersion }) =>
      <div className="native-setting-row" key={id}>
        <div><span>{name}（版 {version}）</span><p className="native-settings-hint">{stateLabel[state]}</p></div>
        {list.management && <span className="paid-offer-actions">
          <button type="button" className="btn-secondary" aria-label={`${name}を外す`} disabled={working}
            onClick={() => void act({ route: 'manage', body: { action: 'remove', pluginId: id, version } })}>外す</button>
          {previousVersion && <button type="button" className="btn-secondary" aria-label={`${name}を前の版に戻す`} disabled={working}
            onClick={() => void act({ route: 'manage', body: { action: 'rollback', pluginId: id, version, previousVersion } })}>前の版に戻す</button>}
        </span>}
      </div>)}
    {list.management && <div className="native-setting-row">
      <button type="button" className="btn-secondary" disabled={working}
        onClick={() => void act({ route: 'manage', body: { action: 'choose' } })}>ファイルを選んで追加</button>
    </div>}
    {list.discoveryFailed && <p className="native-settings-hint" role="status">ダウンロードを確認できませんでした</p>}
    {list.management && list.restartRequired && <>
      <p className="native-settings-hint" role="status">変更を使うには再起動してください</p>
      <div className="native-setting-row">
        <button type="button" className="btn-primary" disabled={working}
          onClick={() => void act({ route: 'manage', body: { action: 'restart' } }, beforeRestart)}>再起動して使い始める</button>
      </div>
    </>}
    {error && <p className="native-settings-hint" role="alert">{error}</p>}
  </section>;
}
