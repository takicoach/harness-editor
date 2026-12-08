import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { browseFolder, type BrowseListing } from '../browseApi';
import { formatSize } from '../../shared/format';
import {TaskProgress} from '../components/TaskProgress';
import { useFocusTrap } from '../useFocusTrap';
import { createMediaKind } from '../../shared/createMedia';
import type { UnavailableMediaRoot } from '../native/fileReference';

export interface PickedFile { name: string; path: string; sizeBytes: number }
interface MediaPickerProps {
  /** ダイアログの見出し。 */
  title: string;
  /** 補足説明（1 行）。 */
  note?: string;
  /** 一覧に出すファイル（無し = 動画、'all' = 動画・音声・画像、'xmeml' = 受け渡し先の編集ソフトの XML、'interchange' = XML と .prproj）。 */
  media?:'all'|'xmeml'|'interchange';
  projectFileLabel?: string;
  /**
   * 画像を複数選べるようにする（新規作成・設計 M6b）。画像の行は押すたびに選択を切り替え、選んだ順に番号を出す。
   * 動画・音声の行は従来どおり押した1件をすぐ選ぶ。
   */
  multiple?: boolean;
  /** 素材を1件選んだ。path は絶対パス。 */
  onPick: (file: PickedFile) => void;
  /** 画像を2枚以上選んで「選んだ画像で作成」を押した（選んだ順）。multiple のときだけ使う。 */
  onPickMany?: (files: PickedFile[]) => void;
  /**
   * フォルダーを選ぶ（コピー先の「場所を指定」）。表示中のフォルダーを選ぶボタンを出す。起点の一覧では選べない。
   * この時のファイルは中身の目安として見せるだけ（押しても選ばない）。
   */
  onPickFolder?: (path: string) => void;
  /** フォルダーを選ぶボタンの文言。 */
  folderLabel?: string;
  onCancel: () => void;
}
const fileIcon = (name: string): string => name.toLowerCase().endsWith('.xml') ? '📄' : ({ audio: '🎵', image: '🖼' } as Record<string, string>)[createMediaKind(name) ?? ''] ?? '🎬';

/**
 * 外付けストレージ等から動画を選ぶための簡易ファイラ（新規作成のリンク取り込み・再リンク用）。
 *
 * ブラウザの file input は選んだファイルの絶対パスを渡さないため、サーバ側の
 * `/api/browse` を叩いて一覧する。走査できるのはサーバが許可した起点の配下だけ。
 * （サイドバーの `FolderBrowser` はプロジェクト一覧で、別物。）
 */
export function MediaPicker({ title, note, onPick, onCancel,media,projectFileLabel,multiple=false,onPickMany,onPickFolder,folderLabel }: MediaPickerProps) {
  const dialog=useRef<HTMLDivElement>(null), titleId=useId();
  useFocusTrap(dialog);
  useLayoutEffect(()=>{
    const opener=dialog.current?.ownerDocument.activeElement;
    dialog.current?.focus({preventScroll:true});
    return ()=>{if(opener instanceof HTMLElement && opener.isConnected)opener.focus({preventScroll:true});};
  },[]);
  const [listing, setListing] = useState<BrowseListing | null>(null);
  const [unavailableRoots, setUnavailableRoots] = useState<UnavailableMediaRoot[]>([]);
  const [chosen, setChosen] = useState<PickedFile[]>([]);
  const toggle = (file: PickedFile) => setChosen((current) => current.some((item) => item.path === file.path)
    ? current.filter((item) => item.path !== file.path) : [...current, file]);
  const [error, setError] = useState<string | null>(null);
  const [placeError, setPlaceError] = useState('');
  const [changingPlaces, setChangingPlaces] = useState(false);
  const desktop = window.harnessDesktop;
  const [loading, setLoading] = useState(true);

  /**
   * 発行済みリクエストの通し番号。**どの応答が新しいかを到着順で推測しない**ための番号で、
   * J-0（一覧更新とライブ差分）の statusSeq、isCurrent(id)、sessionSeed と同じ考え方。
   *
   * 走査 GET は同時に複数飛ぶ: 本体は React.StrictMode（src/app/main.tsx）配下なので
   * マウント時の effect が 2 回走って起点一覧の GET が 2 本出るし、起点タブの連打でも増える。
   * 到着順で setListing すると、遅れて着地した**古い**起点一覧が、その後に選んだフォルダの
   * 一覧を上書きしうる。その状態（path=null・roots あり）は「読み込み中」でも「動画なし」でも
   * 「場所なし」でもないため画面には何も出ず、次のイベントも来ないので永久に固まる
   * （実測: フルスイート e2e `create-project.spec.ts:122` が `.mp-file` を 60s 待って赤）。
   */
  const issued = useRef(0);

  const load = useCallback((path?: string) => {
    const mine = ++issued.current;
    /** この応答が今も最新の要求か（自分より後の要求が出ていたら着地は捨てる）。 */
    const isLatest = (): boolean => issued.current === mine;
    setLoading(true);
    setError(null);
    return Promise.all([media ? browseFolder(path, media) : browseFolder(path), desktop?.unavailableMediaRoots?.() ?? []])
      .then(([res, unavailable]) => {
        if (isLatest()) { setListing(res); setUnavailableRoots(unavailable); }
      })
      .catch((err: unknown) => {
        if (isLatest()) setError(err instanceof Error ? err.message : 'フォルダを開けませんでした');
      })
      .finally(() => { if (isLatest()) setLoading(false); });
  }, [media, desktop]);

  useEffect(() => { load(); }, [load]);

  const changePlaces = async (remove?: Pick<BrowseListing['roots'][number], 'path' | 'key'>) => {
    setChangingPlaces(true);
    setPlaceError('');
    try {
      if (remove) {
        const failure = await desktop?.removeMediaRoot?.(remove.key);
        if (failure) { setPlaceError(failure); return; }
        setChosen(items => items.filter(item => !item.path.startsWith(remove.path + '/')));
        setListing(null);
        load();
      } else {
        const result = await desktop?.chooseMediaRoot?.();
        if (result?.error) setPlaceError(result.error);
        if (result?.path) {
          await load();
          await load(result.path);
        }
      }
    } catch { setPlaceError('場所を変更できませんでした。'); }
    finally { setChangingPlaces(false); }
  };

  const places: Array<BrowseListing['roots'][number] & {reason?: string}> = [
    ...(listing?.roots ?? []),
    ...unavailableRoots.map(root => ({...root, userAdded:true as const})),
  ];
  return (
    <div className="export-overlay" onClick={onCancel}>
      <div ref={dialog} className="export-dialog mp-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        onClick={event=>event.stopPropagation()} onKeyDown={event=>{
          if(event.key!=='Escape'||event.nativeEvent.isComposing||event.keyCode===229)return;
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }}>
        <div className="export-head" id={titleId}>{title}</div>
        {note !== undefined && <p className="mp-note">{note}</p>}

        <div className="mp-roots" role="group" aria-label="場所">
          {places.map((r) => (
            <Fragment key={r.key}>
              <button type="button" title={r.path} disabled={!!r.reason}
                className={'mp-root' + (!r.reason && (listing?.path === r.path || listing?.path?.startsWith(r.path + '/')) ? ' on' : '')}
                onClick={() => load(r.path)}>{r.label}</button>
              {r.reason && <span className="mp-note">{r.reason}</span>}
              {r.userAdded && desktop?.removeMediaRoot && (
                <button type="button" className="mp-place-action" disabled={changingPlaces} aria-label={`${r.label}を取り消す`}
                  onClick={() => void changePlaces(r)}>取り消す</button>
              )}
            </Fragment>
          ))}
          {desktop?.chooseMediaRoot && <button type="button" className="mp-place-action" disabled={changingPlaces}
            onClick={() => void changePlaces()}>＋ 場所を足す</button>}
        </div>
        {placeError && <p className="sme-error mp-error" role="alert">{placeError}</p>}

        <div className="mp-path" title={listing?.path ?? ''}>
          {listing?.path ?? '上の場所から選んでください'}
        </div>

        <div className="mp-list">
          {loading && <div className="mp-empty"><TaskProgress compact label="素材の一覧を読み込んでいます"/></div>}
          {!loading && error !== null && <p className="sme-error mp-error">{error}</p>}
          {!loading && error === null && listing !== null && (
            <>
              {listing.parent !== null && (
                <button type="button" className="mp-row mp-up" onClick={() => load(listing.parent ?? undefined)}>
                  <span className="mp-icon" aria-hidden="true">↩</span>
                  <span className="mp-name">上のフォルダへ</span>
                </button>
              )}
              {listing.dirs.map((d) => (
                <button key={d.path} type="button" className="mp-row mp-dir" onClick={() => load(d.path)}>
                  <span className="mp-icon" aria-hidden="true">📁</span>
                  <span className="mp-name">{d.name}</span>
                </button>
              ))}
              {listing.files.map((f) => {
                const selectable = multiple && createMediaKind(f.name) === 'image', order = chosen.findIndex((item) => item.path === f.path);
                return (
                  <button key={f.path} type="button" className={'mp-row mp-file' + (order >= 0 ? ' mp-selected' : '')} disabled={onPickFolder !== undefined}
                    aria-pressed={selectable ? order >= 0 : undefined} onClick={() => (selectable ? toggle(f) : onPick(f))}>
                    <span className="mp-icon" aria-hidden="true">{fileIcon(f.name)}</span>
                    <span className="mp-name">{f.name}</span>
                    {order >= 0 && <span className="mp-order" aria-label={`${order + 1} 番目`}>{order + 1}</span>}
                    <span className="mp-size">{formatSize(f.sizeBytes)}</span>
                  </button>
                );
              })}
              {listing.path !== null && listing.dirs.length === 0 && (onPickFolder !== undefined || listing.files.length === 0) && (
                <div className="mp-empty">{onPickFolder ? 'この中にフォルダーはありません。このフォルダーを選べます' : `このフォルダに${media==='all'?'素材':media==='xmeml'?'XML':media==='interchange'?(projectFileLabel ?? 'プロジェクトのファイル'):'動画'}はありません`}</div>
              )}
              {listing.path === null && listing.roots.length === 0 && (
                <div className="mp-empty">{desktop?.chooseMediaRoot
                  ? '選べる場所がありません。「＋ 場所を足す」からフォルダを選んでください。'
                  : '選べる場所がありません（外付けを接続してください）'}</div>
              )}
              {listing.truncated && (
                <div className="mp-empty">項目が多いため一部だけ表示しています</div>
              )}
            </>
          )}
        </div>

        <div className="export-actions">
          <button type="button" className="export-cancel" onClick={onCancel}>キャンセル</button>
          {onPickFolder && (
            <button type="button" className="export-start" data-testid="mp-pick-folder" disabled={!listing?.path || loading || error !== null || changingPlaces}
              onClick={() => { if (listing?.path) onPickFolder(listing.path); }}>
              {folderLabel ?? 'このフォルダーを選ぶ'}
            </button>
          )}
          {multiple && chosen.length > 0 && (
            <button type="button" className="export-start" data-testid="mp-confirm"
              onClick={() => (chosen.length === 1 ? onPick(chosen[0]!) : onPickMany?.(chosen))}>
              選んだ画像で作成（{chosen.length} 枚）
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
