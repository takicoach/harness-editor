import { usePaidPlugins } from './usePaidPlugins';
import '../../offer/paid-offer.css';

export function PluginBanner() {
  const { list, working, error, act } = usePaidPlugins();
  const candidate = list?.available ? list.candidates[0] : undefined;
  const restart = list?.available && list.management && list.restartRequired;
  if (!candidate && !restart) return null;
  const update = candidate && list?.installed.some(item => item.id === candidate.id);
  const pack = candidate && `${candidate.name}（版 ${candidate.version}）`;
  return <aside className="paid-offer-band" aria-label={candidate ? '見つかったパック' : 'パックの変更'}>
    <span><span role="status">{candidate ? (update ? `新しい版が見つかりました。 ${pack}` : `${pack}が見つかりました`)
      : '変更を使うには再起動してください'}</span>
      {error && <span role="alert"> {error}</span>}
    </span>
    <span className="paid-offer-actions">
      {candidate && <>
        <button type="button" className="btn btn-primary" disabled={working} onClick={() => void act({ route: 'confirm', candidate })}>
          {update ? '更新する' : '追加する'}
        </button>
        <button type="button" className="btn btn-ghost" disabled={working} onClick={() => void act({ route: 'later', candidate })}>あとで</button>
      </>}
      {restart && <button type="button" className={candidate ? 'btn btn-ghost' : 'btn btn-primary'} disabled={working}
        onClick={() => void act({ route: 'manage', body: { action: 'restart' } })}>再起動して使い始める</button>}
    </span>
  </aside>;
}
