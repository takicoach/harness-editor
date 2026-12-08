// src/app/native/NativeVersionHistoryPanel.tsx
/**
 * 右の縦タブの「履歴」（束 D2・O17）。保存の節目ごとの版の一覧と、その操作。
 * 上に「名前を付けて残す」。行は 時刻（等幅の数字）・誰が（AI の印か「手で」）・何をしたか・変わった物の数「クリップ 1 · 字幕 4」。
 * 行の操作はアイコン（ツールチップ付き）: 比べる（今との違いを言葉で）・この版に戻す（戻す前に今を控える）・別案として複製（案件を複製して開く）。
 * 選んだ行は明るい面＋太字。git の言葉は出さない。行の見た目は Orca の履歴の行を参考にした（ソースは写していない）。
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../Icon';
import { AiMark } from './AiMark';
import { useAiToolChoice } from '../panels/aiToolChoice';
import { describeChangeCounts } from '../../core/sequence/versionDiff';
import { historyLabel } from './trackEditing/historyLabels';
import { isEscape } from './keyboard';
import { NativeApiError, type NativeSession } from './api';
import { compareVersion, duplicateVersion, listVersions, nameVersion, restoreVersion, type VersionComparison, type VersionEntry } from './versionHistoryApi';

interface Props {
  projectId: string;
  /** 保存済みの中身のハッシュ。変わったら一覧を読み直す（保存・AI の保存・戻した時）。 */
  savedContentHash: string;
  /** 未保存の編集があるか（「今」の札は保存済みで編集が無い時だけ）。 */
  dirty: boolean;
  /** AI の作業中・保存中・案件の切り替え中など。戻す・複製・名前付けを止める。 */
  disabled: boolean;
  /** 今の編集の版（押した時に読む）。 */
  read(): { sessionId: string; revision: number } | null;
  /** 入力中の値を確定する。false なら操作をやめる。 */
  prepare(): Promise<boolean>;
  onRestored(state: NativeSession): void;
  onOpenProject(id: string): void;
  onNotice(message: string): void;
}

const pad = (value: number) => String(value).padStart(2, '0');
function timeLabel(iso: string, now = new Date()): string {
  const date = new Date(iso), time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.toDateString() === now.toDateString() ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}
function whatLabel(entry: VersionEntry): string {
  if (entry.kind === 'start') return entry.label ?? '記録の開始';
  if (entry.kind === 'backup') return '戻す前の状態';
  if (entry.label) return entry.label;
  if (entry.kind === 'external') return '外部での変更';
  const operations = entry.operations ?? [];
  if (!operations.length) return '編集';
  return `${historyLabel(operations[0])}${operations.length > 1 ? ` ほか ${operations.length - 1} 件` : ''}`;
}
const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

export function NativeVersionHistoryPanel({ projectId, savedContentHash, dirty, disabled, read, prepare, onRestored, onOpenProject, onNotice }: Props) {
  const [entries, setEntries] = useState<VersionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** 比べた版（ID＋中身ハッシュ）。手での自動保存は同じ ID のまま中身を更新するので、ハッシュまで同じ時だけ結果を出す。 */
  const [comparison, setComparison] = useState<{ id: string; contentHash: string; result?: VersionComparison; error?: string } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  /** 一覧を読み直す合図（比べている間に版の中身が替わった時。選んだ行は ID で持つのでそのまま）。 */
  const [reload, setReload] = useState(0);
  const tool = useAiToolChoice();
  const nameInput = useRef<HTMLInputElement>(null);
  /** 連打の二重実行を止める（working の state は次の描画まで見えない）。 */
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    listVersions(projectId, controller.signal).then(list => {
      if (controller.signal.aborted) return;
      setEntries(list); setError(null);
    }, reason => { if (!controller.signal.aborted) setError(message(reason, '版の履歴を読めませんでした')); });
    return () => controller.abort();
  }, [projectId, savedContentHash, reload]);
  useEffect(() => { if (naming !== null) nameInput.current?.focus(); }, [naming !== null]);

  const blocked = disabled || working;
  const run = async (work: () => Promise<void>, fallback: string) => {
    if (blocked || inFlight.current) return;
    inFlight.current = true;
    try {
      if (!await prepare()) return;
      setWorking(true);
      await work();
    } catch (reason) { onNotice(message(reason, fallback)); }
    finally { inFlight.current = false; setWorking(false); }
  };
  /** 進行中の比べる（別の版を比べ直す・閉じる・画面を離れる時に打ち切る。古い応答で今の結果を上書きしない）。 */
  const comparing = useRef<AbortController | null>(null);
  useEffect(() => () => comparing.current?.abort(), []);
  // 一覧を読み直して、比べていた版が消えたか中身が変わっていたら閉じる（古い比較を見たまま新しい中身を戻さない）。
  // 失敗の知らせだけの時は結果を出していないので、行の新しい中身に付け替えて残す（押せば新しい中身で比べ直す）。
  useEffect(() => {
    if (!comparison || !entries) return;
    const entry = entries.find(item => item.id === comparison.id);
    if (entry && entry.contentHash === comparison.contentHash) return;
    if (entry && comparison.error) { setComparison({ ...comparison, contentHash: entry.contentHash }); return; }
    comparing.current?.abort(); comparing.current = null;
    setComparison(null);
  }, [entries]);
  const compare = async (entry: VersionEntry) => {
    comparing.current?.abort(); comparing.current = null;
    // 開いている結果は閉じる。失敗の知らせが出ている時は比べ直す。
    if (comparison?.id === entry.id && comparison.contentHash === entry.contentHash && !comparison.error) { setComparison(null); return; }
    const current = read();
    if (!current) return;
    const controller = new AbortController(); comparing.current = controller;
    const shown = { id: entry.id, contentHash: entry.contentHash };
    setComparison(shown);
    try {
      const result = await compareVersion(projectId, current.sessionId, entry.id, controller.signal);
      // 比べている間に同じ版 ID の中身が保存で替わっていたら、新しい中身との違いを古い行に出さない。
      // 一覧を読み直して行を新しい中身ハッシュにする（読み直さないと、もう一度比べても古いハッシュの行のまま同じ失敗になる）。
      if (comparing.current === controller) {
        if (result.contentHash === shown.contentHash) setComparison({ ...shown, result });
        else {
          setComparison({ ...shown, error: '比べている間に版の中身が変わりました。もう一度比べてください' });
          setReload(count => count + 1);
        }
      }
    } catch (reason) {
      if (comparing.current === controller) setComparison({ ...shown, error: message(reason, '比べられませんでした') });
    } finally { if (comparing.current === controller) comparing.current = null; }
  };
  /**
   * 戻す・複製が断られたら（409: 版の中身が更新された・素材が欠けた・別の処理が進行中など）一覧を読み直す。別のサーバーの自動保存で
   * 同じ版 ID の中身が替わっていた時、読み直さないと押し直しても古い中身ハッシュを送り続ける（比べるの時と同じ）。
   */
  const reloadOnConflict = async (work: () => Promise<void>) => {
    try { await work(); }
    catch (reason) { if (reason instanceof NativeApiError && reason.status === 409) setReload(count => count + 1); throw reason; }
  };
  const restore = (entry: VersionEntry) => run(() => reloadOnConflict(async () => {
    const current = read();
    if (!current) return;
    onRestored(await restoreVersion(projectId, { sessionId: current.sessionId, expectedRevision: current.revision, versionId: entry.id, expectedContentHash: entry.contentHash }));
    setComparison(null);
    onNotice('この版に戻しました。戻す前の状態も履歴に残しています（元に戻すでも取り消せます）。');
  }), 'この版に戻せませんでした');
  const duplicate = (entry: VersionEntry) => run(() => reloadOnConflict(async () => {
    const { id } = await duplicateVersion(projectId, entry.id, entry.contentHash);
    onOpenProject(id);
  }), '別案を作れませんでした');
  const submitName = () => run(async () => {
    const current = read(), label = naming?.trim();
    if (!current || !label) return;
    setEntries(await nameVersion(projectId, current.sessionId, label));
    setNaming(null);
  }, '名前を付けて残せませんでした');
  const nameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') { event.preventDefault(); void submitName(); }
    if (isEscape(event.nativeEvent)) { event.preventDefault(); setNaming(null); }
  };

  return <div className="native-versions" id="native-panel-versions">
    <div className="native-versions-head">
      {naming === null
        ? <button type="button" className="native-versions-name" disabled={blocked} onClick={() => setNaming('')}><Icon name="plus" size={14} />名前を付けて残す</button>
        : <form className="native-versions-name-form" onSubmit={event => { event.preventDefault(); void submitName(); }}>
          <input ref={nameInput} className="native-versions-name-input" aria-label="版の名前" maxLength={80} placeholder="例: 初稿・確認用" value={naming}
            onChange={event => setNaming(event.target.value)} onKeyDown={nameKey} />
          <button type="submit" className="native-versions-tool" aria-label="残す" data-tooltip="残す" data-tooltip-side="left" disabled={blocked || !naming.trim()}><Icon name="check" size={14} /></button>
          <button type="button" className="native-versions-tool" aria-label="やめる" data-tooltip="やめる" data-tooltip-side="left" onClick={() => setNaming(null)}><Icon name="x" size={14} /></button>
        </form>}
    </div>
    {error && <p className="native-versions-empty" role="alert">{error}</p>}
    {entries && entries.length === 0 && <p className="native-versions-empty">保存すると版が残ります。AI の依頼 1 件・手で編集したひとまとまりごとに 1 つずつ並びます。</p>}
    {entries && entries.length > 0 && <ol className="native-versions-list" aria-label="版の一覧">
      {entries.map(entry => {
        const isSelected = selected === entry.id, current = !dirty && entry.contentHash === savedContentHash;
        const shownComparison = comparison?.id === entry.id && comparison.contentHash === entry.contentHash ? comparison : null;
        return <li key={entry.id} className={`native-versions-row${isSelected ? ' is-selected' : ''}`} data-kind={entry.kind}>
          <button type="button" className="native-versions-main" aria-pressed={isSelected} onClick={() => setSelected(isSelected ? null : entry.id)}>
            <span className="native-versions-line">
              <time className="native-versions-time" dateTime={entry.at}>{timeLabel(entry.at)}</time>
              <span className="native-versions-who">{entry.kind === 'ai' ? <AiMark tool={tool} size={14} label="AI" /> : entry.kind === 'external' ? '外部' : '手で'}</span>
              <span className="native-versions-what">{whatLabel(entry)}</span>
              {current && <span className="native-versions-now">今</span>}
            </span>
            <span className="native-versions-counts">{describeChangeCounts(entry.counts)}</span>
          </button>
          <span className="native-versions-tools">
            <button type="button" className="native-versions-tool" aria-label="比べる" aria-expanded={!!shownComparison} data-tooltip="比べる（今との違い）" data-tooltip-side="left"
              onClick={() => void compare(entry)}><Icon name="compare" size={14} /></button>
            <button type="button" className="native-versions-tool" aria-label="この版に戻す" data-tooltip="この版に戻す（今の状態は控えます）" data-tooltip-side="left"
              disabled={blocked || current} onClick={() => void restore(entry)}><Icon name="undo" size={14} /></button>
            <button type="button" className="native-versions-tool" aria-label="別案として複製" data-tooltip="別案として複製して開く" data-tooltip-side="left"
              disabled={blocked} onClick={() => void duplicate(entry)}><Icon name="branch" size={14} /></button>
          </span>
          {shownComparison && <div className="native-versions-compare" role="status">
            {shownComparison.error ? <p>{shownComparison.error}</p>
              : !shownComparison.result ? <p>比べています…</p>
                : shownComparison.result.lines.length ? <><p className="native-versions-compare-head">この版から今までの違い</p><ul>{shownComparison.result.lines.map(line => <li key={line}>{line}</li>)}</ul></>
                  : <p>今と同じ中身です。</p>}
          </div>}
        </li>;
      })}
    </ol>}
  </div>;
}
