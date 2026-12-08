import {checkRippleDependency,checkedRippleApplication,dependencyRefusalNotice,ripplePreservedIds} from './editing/rippleLockPlan';
import {sequenceContentBytes} from '../../core/sequence/validate';
import { useCallback, useEffect, useRef, useState } from 'react';
import { skippedImageNotice } from '../../core/sequence/migrateLegacy';
import { NativeApiError, fetchFormat3CopyName, nativeRequest, openNativeSequence, saveNativeSequence, uploadNativeAsset, type NativeCommand, type NativeCommandResponse, type NativeSession } from './api';
import { applyLocally, rememberedDocument, withRevision } from './localApply';
import { beginOp, bindOpRevision, markOp, markOpByRevision, noteOpRefetch, setOpServerTiming } from './opTiming';
import type {SequenceAsset,SequenceDocument} from '../../core/sequence/model';
import {useEventChannel} from '../eventBus';
import {prepareLibraryItem,placeLibraryItems} from './library/libraryApi';
import type {PlacementResult} from './library/placement';
import {IMPORT_REASON} from '../../shared/importBatches';
import { MAIN_LOCKED_NOTICE, NO_LOCKS, TrackLockError, LOCK_UNVERIFIABLE_NOTICE, changedLockedTracks, checkLockedCommands, lockedChangedAfterNotice, lockVerdict, type TrackLocks } from './editing/trackLock';
import { mainTracks } from '../../core/sequence/mainTrack';
import {SequenceError} from '../../core/sequence/errors';
import type {SequenceHistorySnapshot} from '../../server/sequence/service';

/** 配置の組み立てが断った理由（送信前なので再送しない）。 */
class LibraryBuildError extends Error {}
/** サーバーでは確定したが、応答が手元の予想と合わなかった（最新の状態は読み直し済み）。利用者へは message をお知らせとして出す。 */
class CommittedUnverifiedError extends Error {}
/** 保存形式が変わる確認で「やめる」と答えた印。何も送らず、知らせも出さない。 */
class FormatChangeDeclined extends Error {}
export const COMMITTED_UNVERIFIED_NOTICE = '編集は反映されました。結果が予想と違うため、最新の状態を読み直しました。内容を確かめ、違っていれば取り消し（⌘Z）で戻してください。';
/** 直近の実行が失敗で終わった時の、画面が自分の失敗の文を出さなくてよい終わり方。committed = 確定したが照合できなかった（成功と同じに片付ける）、declined = 保存形式の確認でやめた（何も出さず元へ戻す）。 */
export type RunEnd = 'committed' | 'declined' | null;
/** 鍵なし（第 3 引数を省いた時）。 */
const NO_LOCK_REF: { readonly current: TrackLocks } = { current: NO_LOCKS };
const CARRY_HISTORY_REF = {current:true} as const;

/**
 * `locks`（段のロック）は、呼び手が描画をまたいで同じ `useRef` を渡す約束。中の `current` を送る時に読むので、
 * 描画ごとに `{ current }` を作り直すと、コールバックが最初の物を握ったままになり鍵が効かなくなる。
 */
export function useNativeSession(projectId: string, deferExternal = false, locks: { readonly current: TrackLocks } = NO_LOCK_REF,
  historyVisible:{readonly current:boolean}=CARRY_HISTORY_REF) {
  const [state, setState] = useState<NativeSession | null>(null), latest = useRef<NativeSession | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  // 共通の検査で止めた知らせ。保存の失敗ではないので error に入れない（入れると保存の状態が error になり自動保存が止まる）。呼ぶたびに新しい物にして、同じ文でも画面が拾い直せるようにする。
  const [lockNotice, setLockNotice] = useState<{ message: string } | null>(null);
  // 直近に失敗した実行が、検査で止められた物か（実行ごとに失敗のたびに書き直す。呼んだ時や成功では触らないので、続けて呼んだ別の実行の結果と取り違えない）。欄・プレビューは false を受けた時だけ読む（同期で読むので state にしない）。実行に届かずに false を返す道は clearLockStop で戻す。
  const lockStop = useRef(false);
  // 保存形式が版 2 から版 3 に変わる最初の 1 回だけ確認する。答えを待っている間の確認（resolve を持つ）と、このセッションで「続ける」と答えた案件（メモリの中だけ。保存の鍵は作らない）。
  const [formatPrompt, setFormatPrompt] = useState<{ resolve: (proceed: boolean) => void; copyName: string | null } | null>(null);
  const formatAnswer = useRef<((proceed: boolean) => void) | null>(null);
  const formatAccepted = useRef<Set<string>>(new Set());
  // 直近の実行が「確定したが照合できなかった」で終わったか。呼び手は false を受けた時だけ読み、範囲・印を成功時と同じに片付ける。次の実行が始まると戻す。
  const committedUnverified = useRef(false);
  // 直近の実行が、保存形式の確認で「やめる」と答えて終わったか。呼び手は false を受けた時だけ読み、自分の失敗の文を出さずに元の状態へ戻す。
  const declinedRun = useRef(false);
  // 直近の実行が成功したが、核が何もしなかった（版が進まなかった）か。呼び手は成功の知らせ・範囲の解除を控える。次の実行が始まると戻す。
  const noChange = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve()), epoch = useRef(0);
  const pendingWork = useRef(0), pendingRefresh = useRef(false), refreshNow = useRef<() => Promise<void> | void>(() => {});
  const refreshError = useRef<string | null>(null);
  // Commands in this session (AI/API/another tab) keep arriving during a field draft: the inspector
  // rebases its draft onto the new revision. Only adopting an external save (a new session read
  // from disk) waits for the input to end, so a draft is never replaced by a reloaded session.
  const refreshBlocked = useRef(false); refreshBlocked.current = busy;
  const reloadDeferred = useRef(false); reloadDeferred.current = deferExternal;
  const pendingReload = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);
  /** 旧形式からの移行で知らせること（読めずに外した画像など）。移行のたびに入れ替える。 */
  const [migrationNotices, setMigrationNotices] = useState<string[]>([]);
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  const [saveProgress,setSaveProgress]=useState<number|null>(null),saveCompleteTimer=useRef<ReturnType<typeof setTimeout>>();
  const pendingSave = useRef<{ sessionId:string;expectedRevision:number;expectedSavedRevision:number;executionId:string } | null>(null);
  const pendingLegacyCuts=useRef<{projectId:string;sessionId:string;expectedRevision:number;executionId:string;planId:string;planDigest:string}|null>(null);
  const accept = useCallback((value: NativeSession) => {
    const current = latest.current;
    if (current && current.sessionId === value.sessionId && (current.document.revision > value.document.revision || current.savedRevision > value.savedRevision)) return;
    if (current && current.sessionId === value.sessionId && current.document.revision === value.document.revision
      && current.savedRevision === value.savedRevision && current.savedContentHash === value.savedContentHash
      && current.historyError === value.historyError
      && JSON.stringify(current.externalChange) === JSON.stringify(value.externalChange)
      && current.canUndo === value.canUndo && current.canRedo === value.canRedo
      && (current.history!==undefined||value.history===undefined)) return;
    // A session revision is immutable. Saving only changes acknowledgement metadata;
    // retain the graph identity so previews, cut maps and media caches stay mounted.
    const next=current&&current.sessionId===value.sessionId&&current.document.id===value.document.id&&current.document.revision===value.document.revision
      ?{...value,document:current.document}:value;
    latest.current = next; setState(next);
  }, []);
  const refreshHistory=useCallback(async(signal:AbortSignal)=>{
    const before=latest.current;
    if(!before||before.history)return;
    const result=await nativeRequest<SequenceHistorySnapshot>(projectId,'/session/history',{sessionId:before.sessionId},signal);
    const current=latest.current;
    if(!signal.aborted&&current&&result.sessionId===current.sessionId&&result.revision===current.document.revision) {
      accept({...current,history:result.history});
    }
  },[projectId,accept]);
  useEffect(() => {
    const generation = ++epoch.current, controller = new AbortController();
    pendingRefresh.current = false; pendingReload.current = false; pendingWork.current = 0; refreshError.current = null; queue.current = Promise.resolve();
    clearTimeout(saveCompleteTimer.current);setSaveProgress(null);saveInFlight.current=null;pendingSave.current=null;
    latest.current = null; setState(null); setLoading(true); setBusy(false); setError(null);
    void openNativeSequence(projectId, controller.signal).then(value => { if (generation === epoch.current && value) accept(value); })
      .catch(error => { if (!controller.signal.aborted) setError(String(error.message ?? error)); })
      .finally(() => { if (generation === epoch.current) setLoading(false); });
    return () => { epoch.current++; controller.abort();clearTimeout(saveCompleteTimer.current); formatAnswer.current?.(false); };
  }, [projectId, accept, reloadKey]);
  /** 版 2 の文書が手元の結果で版 3 になる時だけ確認を出す。続けるなら true（同じ案件では以後聞かない）、やめるなら false。 */
  const confirmFormatChange = useCallback(async (before: SequenceDocument, after: SequenceDocument | null | undefined): Promise<boolean> => {
    if (before.schemaVersion !== 2 || after?.schemaVersion !== 3 || formatAccepted.current.has(projectId)) return true;
    // 戻し方に見せる写しの名前を先に聞く（聞けなければ名前なし）。待つ間に案件が替わったら、やめた扱い。
    const generation = epoch.current;
    const copyName = await fetchFormat3CopyName(projectId);
    if (generation !== epoch.current) return false;
    formatAnswer.current?.(false);
    const proceed = await new Promise<boolean>(resolve => {
      const answer = (value: boolean) => { if (formatAnswer.current !== answer) return; formatAnswer.current = null; setFormatPrompt(null); resolve(value); };
      formatAnswer.current = answer; setFormatPrompt({ resolve: answer, copyName });
    });
    if (proceed) formatAccepted.current.add(projectId);
    return proceed;
  }, [projectId]);
  /** `quiet` が真を返す失敗は共有のエラー（session.error）に書かない。呼び出し側が自分の案内を出す場合に使う。 */
  const run = useCallback((work: () => Promise<NativeSession>, quiet?: (error: unknown) => boolean): Promise<boolean> => {
    const generation = epoch.current;
    pendingWork.current++;
    setBusy(true); setError(null); setLockNotice(null); committedUnverified.current = false; declinedRun.current = false; noChange.current = false;
    const task = queue.current.then(async () => {
      if (generation !== epoch.current) return false;
      try {
        const next = await work();
        if (generation === epoch.current) {
          accept(next); markOpByRevision(next.document.revision, 'accept');
          // 最後の仕事なら busy の解除を文書の差し替えと同じ描画に入れる（別のマイクロタスクで解除すると画面全体をもう一度描く。第4弾）。
          if (queue.current === task) setBusy(false);
        }
        return true;
      }
      catch (error) {
        // 鍵で止めた知らせは、呼び手の quiet に関係なく出す（保存のエラーではなくお知らせとして）（字幕の欄などが自分の案内に替えても理由が消えない。設計 §4(b)・計画 D3）
        lockStop.current = error instanceof TrackLockError;
        committedUnverified.current = error instanceof CommittedUnverifiedError;
        declinedRun.current = error instanceof FormatChangeDeclined;
        if (generation === epoch.current && (error instanceof TrackLockError || error instanceof CommittedUnverifiedError)) setLockNotice({ message: error.message });
        else if (error instanceof FormatChangeDeclined) { /* やめた: 状態も知らせも変えない */ }
        else if (generation === epoch.current && ((error instanceof SequenceError||error instanceof NativeApiError)&&error.code==='COMPLETION_OWNERSHIP_UNKNOWN'||!quiet?.(error))) {
          const names=error instanceof NativeApiError?error.targets.map(id=>latest.current?.document.clips.find(c=>c.id===id)?.name).filter((name):name is string=>!!name):[];
          const dependency=(error instanceof SequenceError||error instanceof NativeApiError)&&error.code==='PROTECTED_DEPENDENCY'&&latest.current;
          setError(dependency?dependencyRefusalNotice(latest.current!.document,locks.current,error.targets):`${error instanceof Error?error.message:String(error)}${names.length?`（${[...new Set(names)].join('、')}）`:''}`);
        }
        return false;
      }
    });
    queue.current = task;
    void task.finally(() => {
      if (generation !== epoch.current) return;
      pendingWork.current--;
      if (queue.current === task) setBusy(false);
    });
    return task;
  }, [accept]);
  const execute = useCallback((command: NativeCommand, quiet?: (error: unknown) => boolean) => {
    // Keep the revision that the user actually edited, even while another request is pending.
    const current = latest.current, executionId = crypto.randomUUID(), generation = epoch.current;
    beginOp(executionId);
    return run(async () => {
      if (!current) throw new Error('編集データがありません');
      const request = { sessionId: current.sessionId, expectedRevision: current.document.revision, executionId, command };
      const compactRequest={...request,omitDocument:true,...(historyVisible.current?{}:{omitHistory:true})};
      // 計測は本番の Response を前提にするが、試験の簡易な偽応答（headers 無し）でもコマンドを失敗させない。
      const onResponse = (response: Response) => { markOp(executionId, 'headers'); setOpServerTiming(executionId, response.headers?.get?.('server-timing') ?? null); };
      if (command.type === 'undo' || command.type === 'redo') {
        // 履歴はサーバーだけが持つが、戻った先は画面が直近に見ていた文書そのもの。内容ハッシュが一致する覚えている文書があれば
        // 版だけ付け替えて採用し、受信・解析・複製を省く（第5弾）。無ければ全文を取り直す。
        const response = await nativeRequest<NativeCommandResponse>(projectId, '/command', compactRequest, undefined, undefined, undefined, onResponse);
        markOp(executionId, 'body');
        if (response.document) { bindOpRevision(executionId, response.document.revision); return response; }
        const remembered = await rememberedDocument(response.contentHash);
        if (remembered) {
          bindOpRevision(executionId, response.appliedRevision);
          const { contentHash: _hash, document: _none, ...rest } = response;
          return { ...rest, document: withRevision(remembered, response.appliedRevision) };
        }
        noteOpRefetch(executionId);
        const full = await nativeRequest<NativeSession>(projectId, '/session/status', { sessionId: current.sessionId });
        bindOpRevision(executionId, full.document.revision);
        return full;
      }
      // 第3弾: 送信と並行して手元でも同じレデューサーを適用し、応答の内容ハッシュと一致すれば応答の文書を省く
      // （受信・解析・複製を省き、触っていないクリップは同じオブジェクトのまま残る）。送信を先に始め、適用は応答待ちの間に行う。
      // 段のロック（設計 §4(b)）: 鍵がある時だけ、送る前に手元で適用してロック中の段を比べ、変わるなら送らない。その結果を応答の照合にも使う（二重に計算しない）。鍵が無ければ今の順（送ってから手元で適用）。
      // 核が手元で断った命令は通す（サーバーが同じ版に同じ核を当て、今までの理由を知らせる）
      // 依存の確かめは送る前に 1 回（画面で確かめ済みならその結果）。手元の適用もその結果を使い、同じ命令を当て直さない。
      checkRippleDependency(current.document, command);
      const checked = checkedRippleApplication(current.document, command);
      const held = locks.current, early = held.size ? applyLocally(current.document, command, checked) : undefined;
      if (early !== undefined) { const blocked = lockVerdict(current.document, early?.document ?? null, held); if (blocked) throw new TrackLockError(blocked); }
      if (early !== undefined && !await confirmFormatChange(current.document, early?.document)) throw new FormatChangeDeclined();
      const pending = nativeRequest<NativeCommandResponse>(projectId, '/command', compactRequest, undefined, undefined, undefined, onResponse);
      const local = early !== undefined ? early : applyLocally(current.document, command, checked);
      const response = await pending;
      markOp(executionId, 'body');
      if('ok' in response&&response.ok===false)throw new Error('編集を確定できませんでした。');
      noChange.current = response.changed === false && response.appliedRevision === current.document.revision;
      if(ripplePreservedIds(command).length){
        const matches=local&&response.executionId===executionId&&response.appliedRevision===local.document.revision&&(response.document
          ? sequenceContentBytes(response.document)===sequenceContentBytes(local.document)&&response.document.revision===local.document.revision
          : await local.contentHash===response.contentHash);
        if(!matches){
          noteOpRefetch(executionId);
          const full=await nativeRequest<NativeSession>(projectId,'/session/status',{sessionId:current.sessionId});
          if(generation===epoch.current)accept(full);
          const names=changedLockedTracks(current.document,full.document,held);
          throw new CommittedUnverifiedError(names.length?lockedChangedAfterNotice(names):COMMITTED_UNVERIFIED_NOTICE);
        }
      }
      if (response.document) { bindOpRevision(executionId, response.document.revision); return response; }
      const localHash = local ? await local.contentHash : null;
      if (local && localHash === response.contentHash && local.document.revision === response.appliedRevision) {
        bindOpRevision(executionId, response.appliedRevision);
        const { contentHash: _hash, document: _none, ...rest } = response;
        return { ...rest, document: local.document };
      }
      // 手元の結果と食い違う（手元で適用できない命令・サーバーだけが知る情報）時は全文を取り直す。
      noteOpRefetch(executionId);
      const full = await nativeRequest<NativeSession>(projectId, '/session/status', { sessionId: current.sessionId });
      bindOpRevision(executionId, full.document.revision);
      return full;
    }, quiet);
  }, [projectId, run, accept, confirmFormatChange, historyVisible]);
  const executeAt = useCallback(async (command: NativeCommand, base: {sessionId:string;revision:number}) => {
    // 試し差し替えの採用用。版は呼んだ時点ではなく、試しを始めた時点に固定する（設計 §4）。
    const executionId = crypto.randomUUID();
    let outcome: 'ok'|'conflict'|'failed'|'unknown'|'cancelled' = 'cancelled'; // 案件切替などで work が一度も送信されなければ 'cancelled'
    const send = () => nativeRequest<NativeSession>(projectId, '/command', { sessionId: base.sessionId, expectedRevision: base.revision, executionId, command,
      ...(historyVisible.current?{}:{omitHistory:true}) });
    // NativeApiError 以外（通信断・応答本文の解析失敗・中断）は結果不明として扱う。同じ実行 ID の再送なのでサーバ側で重複実行されない。
    const classify = (error: unknown) => error instanceof NativeApiError ? (error.status === 409 ? 'conflict' as const : 'failed' as const) : error instanceof SequenceError ? 'failed' as const : 'unknown' as const;
    // conflict（409）と unknown の案内は呼び出し側（useTrialSwap）が出す。共有のエラーに入れると画面は session.error を
    // 知らせより先に表示するため、設計 §4 の文言が隠れる（実ブラウザ監査 Task 6 で判明）。failed は従来どおり共有のエラーに出す。
    const ok = await run(async () => {
      // 試しの採用も送る直前に判定する。試しを始めた版の文書が手元に無い・版が合わない時だけ、確かめられないので止める（取り消し・やり直しと、核が手元で断った命令は通す）
      const held = locks.current, before = latest.current?.document;
      if (before && before.revision === base.revision && command.type !== 'undo' && command.type !== 'redo') {
        try{checkRippleDependency(before, command);}catch(error){outcome='failed';throw error;}
      }
      if (held.size && command.type !== 'undo' && command.type !== 'redo') {
        const trialResult = before && before.revision === base.revision ? applyLocally(before, command, checkedRippleApplication(before, command))?.document ?? null : null;
        const blocked = before && before.revision === base.revision ? lockVerdict(before, trialResult, held) : LOCK_UNVERIFIABLE_NOTICE;
        if (blocked) { outcome = 'failed'; throw new TrackLockError(blocked); }
        if (before && !await confirmFormatChange(before, trialResult)) { outcome = 'cancelled'; throw new FormatChangeDeclined(); }
      }
      try { const next = await send(); outcome = 'ok'; return next; }
      catch (error) {
        if (classify(error) !== 'unknown') { outcome = classify(error); throw error; }
        // 応答が届かなかった時だけ再送する。サーバは同じ実行 ID を重複実行しない（session.ts:40）。
        try { const next = await send(); outcome = 'ok'; return next; }
        catch (retry) { outcome = classify(retry); throw retry; }
      }
    }, error => classify(error) !== 'failed');
    return ok ? 'ok' as const : outcome;
  }, [projectId, run, confirmFormatChange, historyVisible]);
  /** 素材置場の項目を案件へ置く。準備（コピー）はキューの外、配置はキューの中。409 は最新の文書で組み直して 1 回だけ再送する。失敗は共有のエラーに出さず理由を返す。 */
  const placeFromLibrary = useCallback(async (key: string, build: (doc: SequenceDocument, asset: SequenceAsset) => PlacementResult, guard?: () => string | null): Promise<{ ok: true; selectId: string } | { ok: false; message: string }> => {
    const generation = epoch.current, reason = (error: unknown) => error instanceof Error ? error.message : String(error);
    const switched = { ok: false as const, message: '案件が切り替わったため配置を中止しました' };
    let asset: SequenceAsset;
    try { asset = await prepareLibraryItem(projectId, key); } catch (error) { return generation !== epoch.current ? switched : { ok: false, message: reason(error) }; }
    if (generation !== epoch.current) return switched;
    let selectId = '', failure = '';
    const send = async (current: NativeSession): Promise<NativeSession> => {
      if (generation !== epoch.current) throw new LibraryBuildError(switched.message);
      const blocked = guard?.(); if (blocked) throw new LibraryBuildError(blocked);
      const placed = build(current.document, asset);
      if ('error' in placed) throw new LibraryBuildError(placed.error);
      // サーバーは命令の前に素材の登録を足した 1 つの束として実行する。同じ形で通さないと、文書に無い素材は核が手元で断り、検査をすり抜ける
      const lockBlocked = checkLockedCommands(current.document, [{ type: 'batch', commands: [{ type: 'register-assets', assets: [asset] }, ...placed.commands] }], locks.current); if (lockBlocked) throw new LibraryBuildError(lockBlocked);
      selectId = placed.selectId;
      const request = { sessionId: current.sessionId, expectedRevision: current.document.revision, executionId: crypto.randomUUID(), keys: [key], commands: placed.commands };
      try { return await placeLibraryItems<NativeSession>(projectId, request); }
      catch (error) {
        if (error instanceof NativeApiError) throw error;
        // 応答が届かなかった時だけ、同じ実行 ID で 1 回再送する（サーバは同じ実行 ID を重複実行しない）。
        return placeLibraryItems<NativeSession>(projectId, request);
      }
    };
    const ok = await run(async () => {
      const current = latest.current; if (!current) { failure = '編集データがありません'; throw new Error(failure); }
      try { return await send(current); }
      catch (error) {
        if (!(error instanceof NativeApiError) || error.status !== 409) { failure = reason(error); throw error; }
        try {
          accept(await nativeRequest<NativeSession>(projectId, '/session/status', { sessionId: current.sessionId }));
          const refreshed = latest.current; if (!refreshed) throw new Error('編集データがありません');
          return await send(refreshed);
        } catch (retry) { failure = reason(retry); throw retry; }
      }
    }, () => true);
    if (generation !== epoch.current) return switched;
    return ok ? { ok: true, selectId } : { ok: false, message: failure || '配置できませんでした' };
  }, [projectId, run, accept]);
  /** メインの末尾に並べる（素材行・取り込んだ動画）。版はサーバが実行時点の最新で決める。応答が届かなかった時だけ同じ実行 ID で1回再送する。 */
  const appendToMain = useCallback(async (assetIds: string[]): Promise<{ ok: true } | { ok: false; message: string }> => {
    const executionId = crypto.randomUUID(); let failure = '';
    const ok = await run(async () => {
      const current = latest.current; if (!current) { failure = '編集データがありません'; throw new Error(failure); }
      const main = mainTracks(current.document); if ([main.videoTrackId, main.audioTrackId].some(id => !!id && locks.current.has(id))) { failure = MAIN_LOCKED_NOTICE; throw new Error(failure); }
      const body = { sessionId: current.sessionId, executionId, assetIds };
      try { return await nativeRequest<NativeSession>(projectId, '/main/append', body); }
      catch (error) {
        if (error instanceof NativeApiError) { failure = error.message; throw error; }
        try { return await nativeRequest<NativeSession>(projectId, '/main/append', body); }
        catch (retry) { failure = retry instanceof Error ? retry.message : String(retry); throw retry; }
      }
    }, () => true);
    return ok ? { ok: true } : { ok: false, message: failure || 'メインの末尾に追加できませんでした' };
  }, [projectId, run]);
  /** 取り込みの束を確定する（設計 §1）。版はサーバが確定時点の最新で決める。他の画面が先に確定した・確定中の 409 は知らせない（一覧の通知で消える）。 */
  const confirmImport = useCallback((batchId: string, skipFailed: boolean) => {
    const executionId = crypto.randomUUID();
    return run(async () => {
      const current = latest.current; if (!current) throw new Error('編集データがありません');
      const main = mainTracks(current.document); if ([main.videoTrackId, main.audioTrackId].some(id => !!id && locks.current.has(id))) throw new TrackLockError(MAIN_LOCKED_NOTICE);
      const body = { sessionId: current.sessionId, executionId, batchId, skipFailed };
      try { return await nativeRequest<NativeSession>(projectId, '/imports/confirm', body); }
      catch (error) { if (error instanceof NativeApiError) throw error; return nativeRequest<NativeSession>(projectId, '/imports/confirm', body); }
    }, error => error instanceof NativeApiError && (error.code === IMPORT_REASON.confirmed || error.code === IMPORT_REASON.confirming));
  }, [projectId, run]);
  const save = useCallback(() => {
    if (saveInFlight.current) return saveInFlight.current;
    const generation=epoch.current;
    clearTimeout(saveCompleteTimer.current);setSaveProgress(10);
    const progress=(percent:number)=>{if(generation===epoch.current)setSaveProgress(percent);};
    const task = run(async () => {
      const send = async (request: NonNullable<typeof pendingSave.current>) => {
        pendingSave.current = request;
        try { const result = await saveNativeSequence(projectId,request,progress); if(generation===epoch.current)pendingSave.current = null; return result; }
        catch(error) { if (generation===epoch.current&&error instanceof NativeApiError && error.status>=400&&error.status < 500) pendingSave.current = null; throw error; }
      };
      let current = latest.current; if (!current) throw new Error('編集データがありません');
      // Recover an unknown result with the identical execution ID before saving newer edits.
      if (pendingSave.current) { current = await send(pendingSave.current);if(generation!==epoch.current)return current; accept(current); if (!current.dirty) return current; }
      return send({ sessionId: current.sessionId, expectedRevision: current.document.revision,
        expectedSavedRevision: current.savedRevision, executionId: crypto.randomUUID() });
    });
    saveInFlight.current = task; void task.then(ok => {
      if (saveInFlight.current === task) saveInFlight.current = null;
      if(generation!==epoch.current)return;
      setSaveProgress(ok?100:null);
      if(ok)saveCompleteTimer.current=setTimeout(()=>setSaveProgress(null),900);
    });
    return task;
  }, [projectId, run, accept]);
  const migrate = useCallback(() => run(async () => {
    const migrated = await nativeRequest<{ skippedImages?: unknown }>(projectId, '/migrate', { executionId: crypto.randomUUID() });
    // 知らせるのは読めずに外した画像だけ（ほかの移行の記録は従来どおり見せない）。
    const skipped = Array.isArray(migrated.skippedImages) ? migrated.skippedImages : [];
    setMigrationNotices(skipped.flatMap(item => item && typeof item === 'object' && typeof (item as { file?: unknown }).file === 'string' ? [skippedImageNotice((item as { file: string }).file)] : []));
    return nativeRequest<NativeSession>(projectId, '/session', {});
  }), [projectId, run]);
  const upload = useCallback((file: File,onProgress?:Parameters<typeof uploadNativeAsset>[2],onUploaded?:(assetId:string)=>void,role?:'music'|'effect') => run(async () => {
    const asset = await uploadNativeAsset(projectId, file,onProgress,role), current = latest.current;
    onUploaded?.(asset.id);
    if (!current) throw new Error('編集データがありません');
    return nativeRequest<NativeSession>(projectId, '/register', { sessionId: current.sessionId, expectedRevision: current.document.revision,
      executionId: crypto.randomUUID(), assetIds: [asset.id] });
  }), [projectId, run]);
  /**
   * 素材のゴミ箱から戻す。ファイルを戻すのと文書へ入れる（register-assets）のはサーバーの 1 回の要求で、返った状態をそのまま受け取る。
   * 文書へ入れられなければサーバーがファイルをゴミ箱へ戻して断るので、ファイルだけ戻った途中の状態は残らない。断られたら理由を返す（共有のエラーには書かない）。
   * ゴミ箱へ戻せず・戻さずにファイルを元の場所に残した素材は、「外した素材」の枠（サーバーの登録済みの素材から作る）に出る。
   */
  const restoreFromTrash=useCallback(async(entryId:string):Promise<{ok:true;assetId:string}|{ok:false;message:string}>=>{
    let assetId='',failure='';
    const ok=await run(async()=>{
      const current=latest.current;if(!current){failure='編集データがありません';throw new Error(failure);}
      try{
        const result=await nativeRequest<NativeSession&{assetId:string}>(projectId,'/asset-trash/restore',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:crypto.randomUUID(),entryId});
        assetId=result.assetId;return result;
      }catch(error){failure=error instanceof Error?error.message:String(error);throw error;}
    },()=>true);
    return ok&&assetId?{ok:true,assetId}:{ok:false,message:failure||'素材を戻せませんでした。もう一度「復元」を押してください'};
  },[projectId,run]);
  const reference=useCallback((path:string,expectedFingerprint?:string,onRegistered?:(assetId:string)=>void,role?:'music'|'effect')=>run(async()=>{
    const before=latest.current;if(!before)throw new Error('編集データがありません');
    const {asset}=await nativeRequest<{asset:SequenceAsset}>(projectId,'/reference',{path,...(expectedFingerprint?{expectedFingerprint}:{}),...(role?{role}:{})});
    const current=latest.current;
    if(!current||current.sessionId!==before.sessionId||current.document.id!==before.document.id)throw new Error('編集する案件が変わりました');
    const registered=await nativeRequest<NativeSession>(projectId,'/register',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:crypto.randomUUID(),assetIds:[asset.id]});
    onRegistered?.(asset.id);return registered;
  }),[projectId,run]);
  const reconnect=useCallback((assetId:string,path:string)=>run(async()=>{
    const before=latest.current;if(!before)throw new Error('編集データがありません');
    await nativeRequest(projectId,'/reference/reconnect',{assetId,path});
    const current=latest.current;
    if(!current||current.sessionId!==before.sessionId||current.document.id!==before.document.id)throw new Error('編集する案件が変わりました');
    return current;
  }),[projectId,run]);
  const prepareTextStyles=useCallback(()=>run(async()=>{
    const current=latest.current;if(!current)throw new Error('編集データがありません');
    return nativeRequest<NativeSession>(projectId,'/text-styles',{sessionId:current.sessionId,expectedRevision:current.document.revision,executionId:crypto.randomUUID()});
  }),[projectId,run]);
  const importLegacyCutHistory=useCallback(()=>{
    const before=latest.current,generation=epoch.current;
    return run(async()=>{
      if(!before)throw new Error('編集データがありません');
      const owns=()=>generation===epoch.current&&latest.current?.sessionId===before.sessionId&&latest.current.document.id===before.document.id;
      let request=pendingLegacyCuts.current;
      if(request&&(request.projectId!==projectId||request.sessionId!==before.sessionId))request=null;
      if(!request){
        const plan=await nativeRequest<{planId:string;planDigest:string;documentId:string;revision:number}>(projectId,'/legacy-cuts/prepare',{sessionId:before.sessionId,expectedRevision:before.document.revision});
        if(!owns()||latest.current!.document.revision!==before.document.revision||plan.documentId!==before.document.id||plan.revision!==before.document.revision)throw new Error('編集内容が変わりました。旧カットをもう一度読み込んでください。');
        request={projectId,sessionId:before.sessionId,expectedRevision:before.document.revision,executionId:crypto.randomUUID(),planId:plan.planId,planDigest:plan.planDigest};
      }
      if(!owns())throw new Error('編集する案件が変わりました');
      pendingLegacyCuts.current=request;
      const {projectId:_,...body}=request;
      try{
        const next=await nativeRequest<NativeSession>(projectId,'/legacy-cuts/adopt',body);
        if(pendingLegacyCuts.current===request)pendingLegacyCuts.current=null;
        return next;
      }catch(cause){
        // An interrupted response may have committed. Retry that exact command.
        if(cause instanceof NativeApiError&&cause.status>=400&&cause.status<500&&pendingLegacyCuts.current===request)pendingLegacyCuts.current=null;
        throw cause;
      }
    });
  },[projectId,run]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (latest.current?.dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload); return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);
  // Notifications are the fast path; polling/focus recover missed events and reconnects.
  const changed = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw) || !['change','open'].includes(String(raw.type))) return;
    pendingRefresh.current = true; refreshNow.current();
  };
  useEventChannel('sequence', changed, projectId);
  useEventChannel('watch', changed, projectId);
  useEffect(() => {
    if (!state) return;
    const controller = new AbortController(); let inFlight = false;
    const refresh = async () => {
      const current = latest.current;
      if (document.hidden || refreshBlocked.current || pendingWork.current || inFlight || !current) { pendingRefresh.current = true; return; }
      const generation = epoch.current; inFlight = true; pendingRefresh.current = false;
      const owns = () => !controller.signal.aborted && generation === epoch.current;
      const canApply = () => owns() && !refreshBlocked.current && !pendingWork.current && latest.current === current;
      try {
        // 外部変更が出ている間は全体を受け取り、従来どおり自動の読み直しを試みる。それ以外は手元の状態を伝え、
        // 変わっていなければ文書を省いた応答を受ける（設計 §2-4）。
        const known = current.externalChange ? undefined : {revision:current.document.revision,savedRevision:current.savedRevision,savedContentHash:current.savedContentHash,
          canUndo:current.canUndo,canRedo:current.canRedo,historyError:current.historyError??null};
        const status = await nativeRequest<NativeSession|{unchanged:true;sessionId:string}>(projectId, '/session/status', {sessionId:current.sessionId,...(known?{known}:{})}, controller.signal);
        if (!canApply()) { if (owns()) pendingRefresh.current = true; return; }
        if ('unchanged' in status) {
          const previousError = refreshError.current; refreshError.current = null;
          if (previousError) setError(value => value === previousError ? null : value);
          return;
        }
        let next = status;
        if (next.externalChange && !next.dirty && !current.dirty && reloadDeferred.current) pendingReload.current = true;
        else if (next.externalChange && !next.dirty && !current.dirty) {
          pendingReload.current = false;
          const external = next.externalChange;
          next = await nativeRequest<NativeSession>(projectId, '/session/reload', {
            sessionId:next.sessionId, expectedRevision:next.document.revision,
            savedRevision:external.savedRevision, contentHash:external.contentHash, onlyIfClean:true,
          }, controller.signal);
        }
        if (canApply()) {
          accept(next);
          const previousError = refreshError.current; refreshError.current = null;
          if (previousError) setError(value => value === previousError ? null : value);
        }
        else if (owns()) pendingRefresh.current = true;
      } catch (error) {
        // A concurrent edit/save won the revision check. Read it on the next event/poll.
        if (owns() && !(error instanceof NativeApiError && error.status === 409)) {
          refreshError.current = error instanceof Error ? error.message : String(error); setError(refreshError.current);
        }
      } finally {
        inFlight = false;
        if (owns() && pendingRefresh.current && !document.hidden && !refreshBlocked.current && !pendingWork.current) void refresh();
      }
    };
    refreshNow.current = () => refresh();
    if (pendingRefresh.current || state.externalChange) void refresh();
    const timer = setInterval(() => { void refresh(); }, 1500);
    const resume = () => { void refresh(); };
    window.addEventListener('focus', resume); window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => { clearInterval(timer); controller.abort(); refreshNow.current = () => {}; window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume); };
  }, [projectId, state?.sessionId, accept]);
  useEffect(() => { if (!busy && !deferExternal && (pendingRefresh.current || pendingReload.current)) refreshNow.current(); }, [busy, deferExternal]);
  /** 状態（/session/status）を今すぐ読み直す。処理中なら終わった直後に読む（試し差し替えの採用結果が不明なとき。設計 §4）。 */
  const refreshStatus = useCallback(async () => { pendingRefresh.current = true; await refreshNow.current(); }, []);
  const reloadExternal = useCallback(() => {
    const current = latest.current, external = current?.externalChange;
    return run(async () => {
      if (!current || !external) throw new Error('外部変更の状態を再確認してください');
      return nativeRequest<NativeSession>(projectId, '/session/reload', {sessionId:current.sessionId,
        expectedRevision:current.document.revision, savedRevision:external.savedRevision, contentHash:external.contentHash});
    });
  }, [projectId, run]);
  return { state, loading, busy, saveProgress, error, lockNotice, formatPrompt, answerFormatPrompt: (proceed: boolean) => formatAnswer.current?.(proceed), lockStopped: () => lockStop.current, committedUnverified: () => committedUnverified.current, unchanged: () => noChange.current, declined: () => declinedRun.current, clearLockStop: () => { lockStop.current = false; committedUnverified.current = false; declinedRun.current = false; noChange.current = false; }, reloadExternal, refreshStatus, execute, executeAt, placeFromLibrary, appendToMain, confirmImport, save, migrate, migrationNotices, upload, restoreFromTrash, reference, reconnect, prepareTextStyles, importLegacyCutHistory, accept, readCurrent:()=>latest.current,
    refreshHistory, retry: () => setReloadKey(value => value + 1), clearError: () => setError(null) };
}
