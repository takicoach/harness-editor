/**
 * ホームの縦タブの行き先のうち、案件（今のホーム）以外の画面（O8）。
 * - 素材置場: 置場の素材を窓いっぱいに一覧する。中身は編集画面の素材タブの「素材置場」の一覧部品（NativeLibraryPanel）を見るだけで流用。
 * - サムネ: 案件ごとのサムネの表紙を並べ、押すとその案件をサムネの画面で開く（workspaceIntent.ts）。
 * スライドは今の「スライド」の欄（SlidesHomeSection）を、畳まずに出す（NativeApp が描く）。
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../Icon';
import type { ProjectListEntry } from '../../projectSummaries';
import { ProjectCover } from '../../panels/projectCover';
import { NativeLibraryPanel } from '../library/NativeLibraryPanel';
import { libraryFileUrl, useLibraryListing } from '../library/libraryApi';

export function HomePageHead({ title, count, children }: { title: string; count?: string; children?: React.ReactNode }) {
  return <header className="home-page-head"><h1>{title}</h1>{count && <span className="home-page-count">{count}</span>}{children}</header>;
}

export function HomeLibraryPage() {
  const { listing, loading, reload } = useLibraryListing(true);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => { audio.current?.pause(); }, []);
  const audition = (key: string) => {
    audio.current?.pause();
    if (playing === key) { setPlaying(null); return; }
    const player = new Audio(libraryFileUrl(key, 'media'));
    audio.current = player; setPlaying(key);
    player.onended = () => setPlaying(current => (current === key ? null : current));
    void player.play()?.catch(() => setPlaying(null));
  };
  const ok = listing?.ok ? listing : null;
  const total = ok ? ok.catalog.templates.length + ok.catalog.media.length : null;
  return <section className="home-page home-lib" aria-label="素材置場">
    <HomePageHead title="素材置場" count={total === null ? undefined : `${total} 件`} />
    <p className="home-page-lead">どの案件からでも使える素材です。編集画面の素材タブの「素材置場」から、再生位置に置けます。{ok?.directory && <span className="home-lib-path" title={ok.directory}>{ok.directory}</span>}</p>
    <NativeLibraryPanel listing={listing} loading={loading} playingKey={playing} browseOnly onAudition={audition} onPlace={() => {}} onReload={reload} />
  </section>;
}

export function HomeThumbnailsPage({ projects, loading, onOpen }: { projects: readonly ProjectListEntry[]; loading: boolean; onOpen(id: string): void }) {
  const made = projects.filter(project => project.thumbnailCover).length;
  return <section className="home-page home-thumbs" aria-label="サムネ">
    <HomePageHead title="サムネ" count={`${made} / ${projects.length} 件`} />
    <p className="home-page-lead">案件ごとのサムネです。押すと、その案件のサムネの画面を開きます。</p>
    {loading && !projects.length && <p className="home-page-lead" role="status">読み込んでいます…</p>}
    {!loading && !projects.length && <p className="home-page-lead">まだ案件がありません。「案件」から作ってください。</p>}
    <div className="home-thumbs-grid">
      {projects.map(project => <button key={project.id} type="button" className="home-thumbs-card" aria-label={`${project.name}のサムネを開く`} onClick={() => onOpen(project.id)}>
        <span className="home-thumbs-cover"><ProjectCover project={project}><span className="home-thumbs-empty"><Icon name="image" size={16} /></span></ProjectCover></span>
        <span className="home-thumbs-name">{project.name}</span>
        <span className="home-thumbs-meta">{project.thumbnailCover ? 'サムネあり' : 'まだ作っていません'}</span>
      </button>)}
    </div>
  </section>;
}
