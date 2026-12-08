/**
 * 右ドック AI タブの埋め込みターミナル（claude / codex / antigravity）。
 * checking → (need-install → installing →) starting → connected を辿る。
 * xterm は jsdom で描画できないため、このコンポーネントの検証は e2e と
 * 状態機械 unit（claudeTerminalState.test.ts）・判定純関数 unit
 * （aiToolSwitcher.test.ts）に分担する。
 */
import { useEffect, useRef, useState } from 'react';
import type { AiFocusHandle } from '../useAiFocus';
import type { AiLoginState } from '../../shared/aiFocus';
import { useAiPresence } from '../useAiPresence';
import { readinessSteps } from './aiReadiness';
import { AiFocusBar } from './AiFocusBar';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { fetchJson, putJsonPost } from '../fetchJson';
import { nextTerminalPhase, type Phase } from './claudeTerminalState';
import { useThemeValue } from '../layout/useThemeValue';
import { terminalOptions, terminalTheme } from './claudeTerminalOptions';
import { terminalColorsFor } from '../../shared/terminalColors';
import { DEFAULT_AI_TOOL, isAiToolId, type AiToolId } from '../../shared/aiToolId';
import { AI_TOOL_STORAGE_KEY as TOOL_STORAGE_KEY, pickInitialTool, toolButtonState, toolButtonHint, MANUAL_INSTALL_URLS, type ToolInfo } from './aiToolSwitcher';
import { AI_TERMINAL_FOCUS_EVENT } from './aiTerminalFocus';
import { loadAiToolChoice, notifyAiToolChoice, saveAiToolChoice, subscribeAiToolChoice } from './aiToolChoice';
import { AiMark } from '../native/AiMark';
import { dropPaths, hasDroppedFiles, terminalDropText } from './terminalDrop';
import { VoiceNoteButton } from './VoiceNoteButton';
import { useVoiceNoteEnabled } from '../layout/voiceNotePref';
import { warmVoiceNote } from '../voiceNoteApi';
import { AiSetupDialog } from '../setup/AiSetupDialog';

/** AI の切り替えの確認の文言（AI タブの切り替え・帯での選択・開き直した時で同じ）。 */
const switchConfirmText = (from: string, to: string) =>
  `今の ${from} を終了して ${to} に切り替えますか？ 実行中の編集は中断され、会話の内容も残りません。`;
const toolLabel = (list: readonly ToolInfo[], id: AiToolId | null): string => list.find((t) => t.id === id)?.label ?? (id === null ? 'AI' : id);

/** focus は、この端末を開いている画面の状況。起動（ensure・switch）の本文に載せ、サーバはこの画面を主画面にする。 */
export function AiTerminal({ focus = null }: { focus?: AiFocusHandle | null } = {}) {
  const focusRef = useRef(focus);
  focusRef.current = focus;
  // documentElement の data-theme を購読（Waveform.tsx と同じ既存フック）。
  // xterm インスタンスは作り直さず options.theme の再代入で追従させる（下の effect）。
  const theme = useThemeValue();
  // 「声で入力」は設定でオンにした時だけ出す。出ている間に文字化の準備を始めておく（初回は十数秒かかる）。
  const voiceNoteEnabled = useVoiceNoteEnabled();
  useEffect(() => { if (voiceNoteEnabled) warmVoiceNote(); }, [voiceNoteEnabled]);
  const [phase, setPhaseRaw] = useState<Phase>('checking');
  const phaseRef = useRef<Phase>('checking');
  const [error, setError] = useState<string | null>(null);
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [removedEnv, setRemovedEnv] = useState<string[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  /** サーバーが実際に起動しているツール。表示は必ずこれを正本にする。 */
  const [actualTool, setActualTool] = useState<AiToolId | null>(null);
  /** ユーザーが選んだツール（起動要求）。 */
  const [wantTool, setWantTool] = useState<AiToolId>(DEFAULT_AI_TOOL);
  const [notes, setNotes] = useState<string[]>([]);
  const [switching, setSwitching] = useState(false);
  /** I1: 「再確認」の連打で recheck=1 の GET が複数飛ばないようにする in-flight ガード。 */
  const [rechecking, setRechecking] = useState(false);
  // 「AI の準備」のダイアログ（計画 B2a）。開いている間だけ状態を読む。
  const [setupOpen, setSetupOpen] = useState(false);
  /**
   * I2: 導入中のツール id（無ければ null）。`phase` は「今 wantTool の端末がどの段階か」
   * を表す別の状態機械で、もう一方のツールが connected 中でも導入進捗はここで独立に追う。
   */
  const [installingTool, setInstallingTool] = useState<AiToolId | null>(null);
  /** 起動の目的。login はログインのための起動（最初の依頼を渡さない）。 */
  const [purpose, setPurpose] = useState<'work' | 'login'>('work');
  /** AI がログインの切れで終わった（Codex のログアウト後など）。案内の文言を変える。 */
  const [loginExpired, setLoginExpired] = useState(false);
  const purposeRef = useRef<'work' | 'login'>('work');
  /**
   * takeover phase に落ちた理由。'takeover'（別タブがこの端末を奪った）と
   * 'stale'（別タブのツール切替でこの接続が無効になった）は原因が違い、
   * 利用者が取るべき次の行動の理解も変わるため、文言を出し分ける
   * （Minor 1: 以前は stale でも setError と takeover 文言が両方出て二重表示だった）。
   */
  const [takeoverReason, setTakeoverReason] = useState<'takeover' | 'stale'>('takeover');
  /** ファイルを端末の上に重ねている間だけ true（受け付けの目印を出す）。 */
  const [dropHover, setDropHover] = useState(false);
  /** ドロップしたファイルをブラウザ版がサーバーへ送っている間だけ true。 */
  const [attaching, setAttaching] = useState(false);
  const wantToolRef = useRef<AiToolId>(DEFAULT_AI_TOOL);
  useEffect(() => { wantToolRef.current = wantTool; }, [wantTool]);
  const toolsRef = useRef<ToolInfo[]>([]);
  toolsRef.current = tools;
  const switchToolRef = useRef<(next: AiToolId) => Promise<void>>(async () => {});
  /** 実際に動いている AI を「次に頼む AI」にそろえる（下端の帯の表示を実体とずらさない。束 A O6）。 */
  function syncChoice(tool: AiToolId | null): void {
    if (tool !== null && loadAiToolChoice() !== tool) saveAiToolChoice(tool);
  }
  // 下端の帯（別の部品）で「次に頼む AI」を変えたら、ここの切り替えの処理で切り替える（確認を出す）。
  // 取り消した・使えない AI だった時は、選択を今の AI へ戻して帯の表示もそろえる。
  useEffect(() => subscribeAiToolChoice((tool) => {
    if (tool === wantToolRef.current || toolsRef.current.length === 0) return;
    const info = toolsRef.current.find((t) => t.id === tool);
    const done = info !== undefined && toolButtonState(info) === 'ready' ? switchToolRef.current(tool) : Promise.resolve();
    void done.finally(() => syncChoice(wantToolRef.current));
  }), []);
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  // I-1: term がまだ無い間に届いた出力（scrollback・生チャンク）を溜めておくバッファ。
  // auth-ok → connected の phase 遷移は React の passive effect（term.open()）を
  // 挟むため、その間に届いたフレームを termRef.current?.write の `?.` で無言破棄しない。
  const pendingWriteRef = useRef<string[]>([]);
  // starting effect（deps: [phase]）が ensure() 呼び出し時点の最新テーマを読むための ref。
  // theme を effect の deps に入れると「テーマを変えるたびに再接続」になってしまうため、
  // ref 経由で「今の値」だけ渡す（claude 本体のテーマは起動時に一度渡せば十分 — 下記コメント）。
  const themeRef = useRef(theme);
  useEffect(() => { themeRef.current = theme; }, [theme]);

  /** term が張られていればそのまま書く。無ければ後で connected effect が flush する。 */
  function writeTerm(data: string): void {
    if (termRef.current) termRef.current.write(data);
    else pendingWriteRef.current.push(data);
  }

  function dispatch(ev: Parameters<typeof nextTerminalPhase>[1]): void {
    const next = nextTerminalPhase(phaseRef.current, ev);
    phaseRef.current = next;
    setPhaseRaw(next);
    if (ev.type === 'restart') setRemovedEnv([]);
    // defer #7: 再接続の成功（restart 着手／auth-ok）で古い失敗文言を残さない。
    if (ev.type === 'restart' || ev.type === 'ws-auth-ok') setError(null);
  }

  /**
   * ツール一覧を取得し直す。初回取得・導入完了後の反映・「再確認」ボタンの
   * いずれからも呼ぶ共通経路（申し送り: TTL（5秒）任せにすると
   * 「導入したのに未導入と出る」に戻るため、導入完了検知の直後に必ず呼ぶ）。
   *
   * I1（レビュー指摘）: `recheck=true` は「再確認」ボタン押下時専用。サーバーの
   * TOOL_CACHE_TTL_MS（5秒）を素通しして毎回実探索させる。初回取得・導入完了後の
   * 自動反映は通常どおりキャッシュを使う（乱打防止・不要な探索を増やさない）。
   */
  async function refreshTools(recheck = false, afterSetup = false, offerChoice = false, alive: () => boolean = () => true): Promise<AiToolId | null> {
    const s = await fetchJson<{ tools: ToolInfo[]; current: AiToolId | null; notes: string[] }>(
      recheck ? '/api/ai/tools?recheck=1' : '/api/ai/tools',
    );
    // 一覧が届く前に AI タブを閉じた（Strict Mode の 1 回目の後始末も含む）なら、確認・切り替え・起動をしない。
    if (!alive()) return null;
    setTools(s.tools);
    setNotes(s.notes);
    let current = s.current;
    // 開いた時: AI タブを閉じている間に下端の帯で選んだ AI（保存した選択）が、動いている AI と違えば、
    // 動いている AI で上書きせず、普通の切り替えと同じ確認を出す。起動（status）の前に切り替えて、起動を二重にしない。
    const requested = offerChoice ? loadAiToolChoice() : null;
    if (requested !== null && current !== null && requested !== current
      && s.tools.some((t) => t.id === requested && toolButtonState(t) === 'ready')
      && window.confirm(switchConfirmText(toolLabel(s.tools, current), toolLabel(s.tools, requested)))) {
      try { current = (await switchPty(requested)).actualTool; }
      catch (err) { if (alive()) setError(err instanceof Error ? err.message : String(err)); }
      if (!alive()) return current;
    }
    // サーバーが既に起動しているならそれを正本にする（表示と実体をずらさない）。
    const initial = current ?? pickInitialTool(s.tools, localStorage.getItem(TOOL_STORAGE_KEY));
    if (initial !== null) { setWantTool(initial); wantToolRef.current = initial; }
    setActualTool(current);
    // 「AI の準備」の後は選ばれた AI を残す（closeSetup がそれと今の AI を比べて切り替える）。
    if (!afterSetup) syncChoice(current);
    const usable = initial !== null && s.tools.some((t) => t.id === initial && t.installed && t.versionOk);
    // 準備（導入・ログイン）ができるまでは作業用に起動しない（設計書 7）。確かめられなければ起動する。
    const login: AiLoginState = usable && initial !== null
      ? await fetchJson<{ state: AiLoginState }>(`/api/ai/login?tool=${initial}`).then(r => r.state).catch(() => 'unknown' as const)
      : 'unknown';
    if (!alive()) return current;
    // 「AI の準備」の後は、案内の段（導入・ログイン）を checking へ戻してから status を送り、読み直した状態で先へ進める。
    // 読み終えてから戻すのは、読めなかった時に案内（「ログインする」など）を消したまま止めないため。
    if (afterSetup) dispatch({ type: 'recheck' });
    dispatch({ type: 'status', installed: usable, login });
    // サーバーで今動いている AI（無ければ null）。「AI の準備」の後に、選ばれた AI へ切り替えるかを決めるのに使う。
    return current;
  }

  // 初回: ツール一覧と導入状態を確認。
  useEffect(() => {
    let alive = true;
    refreshTools(false, false, true, () => alive).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, []);

  // 導入中: 1 秒ポーリング。
  // I2（レビュー指摘）: 以前は `phase==='installing'` にだけ掛かっていたため、片方の
  // ツールが connected 中はもう一方の導入を始めても phase が 'installing' へ進まず
  // （claudeTerminalState の install-start は need-install/install-failed からしか
  // 遷移しない）、このポーリングも進捗の自動反映も起きなかった。`installingTool`
  // （ツール単位の独立 state）を正にして、現在の全体 phase から切り離す。
  useEffect(() => {
    if (installingTool === null) return;
    const t = setInterval(() => {
      // 道具ごとに導入の仕事が分かれた（計画 B1）ので、導入中の道具の状態を読む。省略すると既定の AI の状態になる。
      fetchJson<{ phase: 'idle' | 'running' | 'done' | 'failed'; log: string[]; error?: string }>(
        `/api/ai/install/status?tool=${encodeURIComponent(installingTool)}`,
      ).then((s) => {
        setInstallLog(s.log.slice(-8));
        if (s.error !== undefined) setError(s.error);
        if (s.phase === 'done' || s.phase === 'failed') {
          setInstallingTool(null);
          // 導入完了は TTL を待たず即座に再検出する（申し送り参照）。
          if (s.phase === 'done') void refreshTools().catch(() => { /* 次の操作で再試行 */ });
        }
        // phase が need-install/installing 側にいる時（従来の単一ツール導入フロー）は
        // 引き続きここで駆動する。connected 等では nextTerminalPhase が現状維持を返すため
        // 無害（申し送り: 既存の状態機械はそのまま・拡張しない）。
        dispatch({ type: 'install-status', phase: s.phase });
      }).catch(() => { /* 次のポーリングで再試行 */ });
    }, 1000);
    return () => clearInterval(t);
  }, [installingTool]);

  // starting: pty ensure → トークン → WS → auth → xterm attach。
  useEffect(() => {
    if (phase !== 'starting') return;
    let cancelled = false;
    // C-1: 直前の ws（exited/takeover からの再起動で残っている旧接続）を必ず閉じてから
    // 新しい接続を張る。閉じずに新 ws を作ると、旧 ws がサーバから受ける takeover/
    // terminate の遅延イベント（onmessage/onerror/onclose）が新セッションの phase を
    // 後から汚染する（新品の端末が「別のタブで開かれました」等と誤表示し、キー入力も
    // wsRef が null に潰されて黙って消える）。close() 自体は非同期（'close' イベントは
    // 後で発火する）だが、この後 2 回の await（ensure/token）を挟むため、サーバ側が
    // close を処理し writer をクリアするのに十分な時間が空く。
    wsRef.current?.close();
    wsRef.current = null;
    pendingWriteRef.current = [];
    (async () => {
      try {
        // 修正2（テーマ追従）: claude 本体の配色は起動時の --settings で固定され、
        // プロセス起動後にエディタのテーマを切り替えても claude の出力色は変わらない
        // 制約がある（claudeArgs/EnsureOpts 参照）。ここで送るのは「今の」テーマでよい。
        const ensured = await putJsonPost<{ actualTool: AiToolId | null; notes: string[] }>(
          '/api/pty/ensure',
          { theme: themeRef.current, tool: wantToolRef.current, purpose: purposeRef.current, ...(focusRef.current ? { focus: focusRef.current.beat() } : {}) },
        ).catch(async (err: unknown) => {
          // tool-mismatch（409）は「別タブが別のツールを動かしている」。エラーで止めず
          // サーバーの実ツールへ表示を寄せ、そのまま接続する。
          const fresh = await fetchJson<{ tools: ToolInfo[]; current: AiToolId | null; notes: string[] }>(
            '/api/ai/tools',
          ).catch(() => null);
          if (fresh?.current != null) {
            setTools(fresh.tools);
            setWantTool(fresh.current);
            wantToolRef.current = fresh.current;
            return { actualTool: fresh.current, notes: fresh.notes };
          }
          throw err;
        });
        if (cancelled) return;
        setActualTool(ensured.actualTool);
        // Minor 2: ok:true なら actualTool === 要求ツールというサーバー契約に暗黙で
        // 依存せず、実際に返ってきた actualTool へ wantTool（切替行のハイライト）も
        // 明示的に合わせる。表示は常にサーバー正本、という原則の徹底。
        if (ensured.actualTool !== null) {
          setWantTool(ensured.actualTool);
          wantToolRef.current = ensured.actualTool;
        }
        setNotes(ensured.notes);
        const { token } = await fetchJson<{ token: string }>('/api/pty/token');
        if (cancelled) return;
        const ws = new WebSocket(`ws://${location.host}/api/pty`);
        wsRef.current = ws;
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
        ws.onmessage = (e) => {
          // 自分が現在の接続でなければ無視する（旧 ws の遅延イベントで phase を汚染しない。C-1）。
          if (wsRef.current !== ws) return;
          if (typeof e.data !== 'string') return;
          if (e.data.startsWith('{')) {
            let m: { type?: string; data?: string; code?: number; keys?: string[]; reason?: unknown };
            try { m = JSON.parse(e.data); } catch { writeTerm(e.data); return; }
            if (m.type === 'auth-ok') { dispatch({ type: 'ws-auth-ok' }); return; }
            if (m.type === 'data' && typeof m.data === 'string') { writeTerm(m.data); return; }
            if (m.type === 'scrollback' && typeof m.data === 'string') { writeTerm(m.data); return; }
            if (m.type === 'removed-env' && Array.isArray(m.keys)) { setRemovedEnv(m.keys); return; }
            if (m.type === 'exit') {
              const code = typeof m.code === 'number' ? m.code : -1;
              const reason = m.reason === 'auth' ? 'auth' : null;
              if (reason === 'auth') { purposeRef.current = 'work'; setPurpose('work'); setLoginExpired(true); }
              dispatch({ type: 'ws-exit', code, reason });
              return;
            }
            if (m.type === 'takeover') { setTakeoverReason('takeover'); dispatch({ type: 'ws-takeover' }); return; }
            if (m.type === 'stale') {
              // 別タブでのツール切替（switchTool）が pty の sessionId を入れ替えた後、
              // この接続の sessionId が一致しなくなったとサーバーが判定した合図。
              // 生テキストで端末に書くと `{"type":"stale"}` がそのまま表示されてしまう
              // ため必ずここで捕まえる（申し送り1）。onclose 側では再接続しない
              // （申し送り2: 切替の窓で認証を終えた世代を自動再接続で復活させるとループする）。
              // Minor 1: ここで setError も呼ぶと takeover phase の描画文言と二重表示に
              // なるため、理由だけ takeoverReason に記録し文言は描画側に一本化する。
              setTakeoverReason('stale');
              ws.close();
              dispatch({ type: 'ws-takeover' });
              return;
            }
            if (m.type === 'auth-failed') {
              setError('接続の認証に失敗しました。再読み込みしてください。');
              ws.close();
              dispatch({ type: 'fail', message: '接続の認証に失敗しました' });
              return;
            }
            // 生出力は常に {type:'data'} で届くため、ここに来る JSON は未知の制御
            // メッセージ。端末に流さず無視する（表示すると裸の JSON が見えてしまう）。
            return;
          }
          writeTerm(e.data);
        };
        ws.onerror = () => {
          if (wsRef.current !== ws) return; // 旧接続の遅延 error で新 phase を汚染しない（C-1）
          setError('AI への接続に失敗しました。ネットワークを確認してください。');
          dispatch({ type: 'fail', message: 'AI への接続に失敗しました' });
        };
        ws.onclose = () => { if (wsRef.current === ws) wsRef.current = null; };
      } catch (err) {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          dispatch({ type: 'fail', message });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [phase]);

  // connected: xterm を張る（StrictMode 二重マウント対策に dispose を必ず返す）。
  useEffect(() => {
    if (phase !== 'connected' || hostRef.current === null) return;
    const term = new Terminal(terminalOptions(themeRef.current));
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    // I-1: term ができる前（auth-ok → connected の passive effect 反映待ちの間）に
    // 届いた scrollback/出力をここで再生する。termRef.current 未設定の間の書き込みは
    // pendingWriteRef に溜まっている（writeTerm 参照）。
    if (pendingWriteRef.current.length > 0) {
      for (const chunk of pendingWriteRef.current) term.write(chunk);
      pendingWriteRef.current = [];
    }
    termRef.current = term;
    const send = (data: string) => wsRef.current?.send(JSON.stringify({ type: 'input', data }));
    const d1 = term.onData(send);
    const ro = new ResizeObserver(() => {
      fit.fit();
      wsRef.current?.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    });
    ro.observe(hostRef.current);
    return () => { d1.dispose(); ro.disconnect(); term.dispose(); termRef.current = null; };
  }, [phase]);

  // ドラッグを端末の外で離した・取り消した時に、受け付けの目印を残さない。
  useEffect(() => {
    if (!dropHover) return;
    const clear = () => setDropHover(false);
    window.addEventListener('drop', clear); window.addEventListener('dragend', clear); window.addEventListener('blur', clear);
    return () => { window.removeEventListener('drop', clear); window.removeEventListener('dragend', clear); window.removeEventListener('blur', clear); };
  }, [dropHover]);

  // 修正2（テーマ追従）: data-theme が動的に切り替わった時、既に張られている xterm
  // インスタンスを作り直さず options.theme の再代入だけで配色を追従させる
  // （xterm はこの再代入をサポートしている）。claude 本体（pty の中身）の出力色は
  // 起動時の --settings で固定済みのため、ここでは変わらない（xterm 側の見た目だけ）。
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = terminalTheme(theme);
  }, [theme]);

  // ボタンの依頼を入力欄に貼った後、端末にカーソルを置く（送るのは利用者の Enter）。
  useEffect(() => {
    const focusTerm = () => termRef.current?.focus();
    window.addEventListener(AI_TERMINAL_FOCUS_EVENT, focusTerm);
    return () => window.removeEventListener(AI_TERMINAL_FOCUS_EVENT, focusTerm);
  }, []);

  // コンポーネント全体の unmount 時に WS を確実に閉じる。phase 遷移（starting→connected 等）
  // のたびには実行しない（deps: [] で mount/unmount 1 回のみ）ため、接続確立直後に
  // 誤って閉じてしまうことがない。
  useEffect(() => {
    return () => {
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  /** 表示名。tools 一覧に無い ID でもラベル欠落で落ちないよう ID 自体へフォールバックする。 */
  const currentLabel = (id: AiToolId | null): string => toolLabel(tools, id);

  async function handleInstall(tool: AiToolId): Promise<void> {
    if (installingTool !== null) return; // Minor 4: 導入中の連打で POST を重複させない
    setError(null);
    try {
      await putJsonPost('/api/ai/install', { tool });
      setInstallingTool(tool);
      // 既存の単一ツール導入フロー（need-install/install-failed からの遷移）は
      // そのまま dispatch で駆動する。connected 等では nextTerminalPhase が現状維持を
      // 返すため無害（I2 申し送り: 既存の状態機械は拡張しない）。
      dispatch({ type: 'install-start' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * 「AI の準備」を閉じた後（「あとでやる」・✕・「編集を始める」のどれでも）、道具の一覧を読み直す（計画 B2a・B2c）。
   * ダイアログで入れた・ログインした・選んだ AI（AI_TOOL_STORAGE_KEY）を、上のボタンと案内へ反映するため。
   * 読み直した後に recheck を送る（refreshTools の afterSetup）: 案内の段（導入・ログイン）は checking へ戻り、
   * 読み直した状態（status）で先へ進む。これが無いと、ダイアログで準備を終えても「導入してください」「ログインする」のまま残る。
   * 起動中・接続中の端末は recheck でも status でも変わらない（止めない）。
   */
  async function closeSetup(finished: boolean): Promise<void> {
    setSetupOpen(false);
    let current: AiToolId | null;
    try {
      current = await refreshTools(false, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (!finished || current === null) return;
    // 「編集を始める」で選ばれた AI が、今動いている AI と違う時だけ、今ある切り替えの処理で切り替える
    // （確認を出し、会話が消える事を知らせてから）。動いていない時は、読み直しが保存された選択を既に選んでいる。
    let chosen: string | null = null;
    try { chosen = localStorage.getItem(TOOL_STORAGE_KEY); } catch { /* 選択を読めない時は切り替えない */ }
    if (isAiToolId(chosen) && chosen !== current) await handleSwitchTool(chosen);
  }

  /** 「再確認」ボタン。押下中は disabled にして二重送信を防ぐ（Minor 4 と同種のガード）。 */
  async function handleRecheck(): Promise<void> {
    if (rechecking) return;
    setRechecking(true);
    try {
      await refreshTools(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRechecking(false);
    }
  }

  /**
   * 端末へ落とされたファイルのパスを貼り付けとして入力する。ターミナルアプリへの
   * ドラッグと同じ入力になるため、claude は画像パスを添付画像として取り込む。
   * 送信（Enter）はしない。利用者が指示を書き足してから送れるようにする。
   */
  async function handleDropFiles(files: File[]): Promise<void> {
    if (!files.length || attaching) return;
    // 落とした時点の端末と接続に貼り付け先を固定する。送信中にツール切替・再起動で
    // 入れ替わった場合、新しい会話へ前の会話向けのファイルを貼らない。
    const term = termRef.current, ws = wsRef.current;
    if (!term || !ws) return;
    setError(null);
    setAttaching(true);
    try {
      const text = terminalDropText(await dropPaths(files));
      if (termRef.current !== term || wsRef.current !== ws || phaseRef.current !== 'connected') {
        throw new Error('送信中に AI との接続が切り替わったため、ファイルを渡しませんでした。もう一度ドロップしてください');
      }
      term.paste(text);
      term.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttaching(false);
    }
  }

  /**
   * 声で入力した文を端末の入力欄へ貼る（ファイルのドロップと同じ入力）。送信（Enter）はしない。
   * 文字にしている間に接続が切れた・切り替わった時は貼らずに知らせる。
   */
  function pasteVoiceNote(text: string): void {
    const term = termRef.current;
    if (!term || !wsRef.current || phaseRef.current !== 'connected') {
      setError('AI との接続が切れたため、話した文を貼れませんでした。接続してからもう一度話してください');
      return;
    }
    setError(null);
    term.paste(text);
    term.focus();
  }

  /**
   * ツール切替。確認ダイアログ → /api/pty/switch → 成功したら wsRef を閉じて
   * dispatch({type:'restart'}) で starting effect を再実行させる
   * （connected からの restart は claudeTerminalState.ts の拡張で許可済み）。
   * 再接続の発火はこの応答後（switchTool 成功）に限定する — onclose では再接続しない
   * （申し送り2）。
   */
  /** 「ログインする」: 最初の依頼を渡さずに起動し、端末でログインしてもらう。 */
  function handleLoginOpen(): void {
    purposeRef.current = 'login';
    setPurpose('login');
    dispatch({ type: 'login-open' });
  }
  /** 「ログインできたので始める」: ログインを確かめてから、作業用に起動し直す（ここで最初の依頼が 1 回入る）。 */
  async function handleLoginDone(): Promise<void> {
    const tool = actualTool ?? wantTool;
    const state = await fetchJson<{ state: AiLoginState }>(`/api/ai/login?tool=${tool}`).then(r => r.state).catch(() => 'unknown' as const);
    if (state === 'missing') { setError('まだログインできていないようです。下の AI の画面の案内どおりにログインしてから押してください。'); return; }
    setSwitching(true);
    setError(null);
    try {
      purposeRef.current = 'work';
      setPurpose('work');
      setLoginExpired(false);
      await putJsonPost('/api/pty/switch', { tool, theme: themeRef.current, purpose: 'work', ...(focusRef.current ? { focus: focusRef.current.beat() } : {}) });
      wsRef.current?.close();
      wsRef.current = null;
      dispatch({ type: 'restart' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  }

  /** サーバーの端末を next の AI に切り替える（確認は呼び手が出す）。選択の保存と知らせまで行う。 */
  async function switchPty(next: AiToolId): Promise<{ actualTool: AiToolId; notes: string[] }> {
    // 切り替え先のログインを確かめてから起動する（設計書 7）。未ログインなら最初の依頼を渡さず、ログイン用に起動する。確かめられなければ作業用に起動する。
    const loginState = await fetchJson<{ state: AiLoginState }>(`/api/ai/login?tool=${next}`).then(r => r.state).catch(() => 'unknown' as const);
    const nextPurpose: 'work' | 'login' = loginState === 'missing' ? 'login' : 'work';
    purposeRef.current = nextPurpose;
    setPurpose(nextPurpose);
    const r = await putJsonPost<{ actualTool: AiToolId; notes: string[] }>('/api/pty/switch', {
      tool: next,
      theme: themeRef.current,
      purpose: nextPurpose,
      ...(focusRef.current ? { focus: focusRef.current.beat() } : {}),
    });
    // 知らせる前に、この端末が選んでいる AI を新しい AI にする。知らせは同じ窓のこの端末にも届くので、
    // 先に変えておかないと自分の知らせを「前の AI へ戻す」と読み、前の AI を選択へ書き戻してしまう。
    wantToolRef.current = r.actualTool;
    setWantTool(r.actualTool);
    localStorage.setItem(TOOL_STORAGE_KEY, r.actualTool);
    notifyAiToolChoice(r.actualTool);
    setNotes(r.notes);
    return r;
  }

  async function handleSwitchTool(next: AiToolId): Promise<void> {
    if (next === wantTool || switching) return;
    const ok = window.confirm(switchConfirmText(currentLabel(actualTool ?? wantTool), currentLabel(next)));
    if (!ok) return;
    setSwitching(true);
    setError(null);
    try {
      const r = await switchPty(next);
      setWantTool(r.actualTool);
      wantToolRef.current = r.actualTool;
      setActualTool(r.actualTool);
      wsRef.current?.close();
      wsRef.current = null;
      dispatch({ type: 'restart' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  }

  switchToolRef.current = handleSwitchTool;

  const presence = useAiPresence(phase === 'starting' || phase === 'connected');
  const readiness = readinessSteps({ phase, purpose, connected: presence?.connected === true, loginExpired,
    cliCheckFailed: presence?.cliCheck?.state === 'failed' ? presence.cliCheck.message ?? '理由は分かりません' : null });

  return (
    <div className="clt">
      {(phase === 'starting' || phase === 'connected') && <AiFocusBar view={presence?.focus ?? null} />}
      {/* AI の切り替え（束 A O6）: AI の印だけの小さな切替（24px、選んでいる物は面）。名前と見つかった場所はツールチップ。
          説明の行は使えない AI にだけ 1 行ずつ出す（導入・手順・再確認の導線）。 */}
      <div className="clt-tools" role="radiogroup" aria-label="使う AI">
        {tools.map((t) => {
          const state = toolButtonState(t);
          const on = t.id === wantTool && state === 'ready';
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={t.label}
              aria-describedby={state === 'ready' ? undefined : `clt-hint-${t.id}`}
              data-tooltip={`${t.label}（${toolButtonHint(t)}）`}
              className={on ? 'clt-tool clt-tool-on' : 'clt-tool'}
              data-state={state}
              disabled={switching || state !== 'ready'}
              onClick={() => void handleSwitchTool(t.id)}
            >
              <AiMark tool={t.id} size={16} />
            </button>
          );
        })}
      </div>
      {tools.some((t) => toolButtonState(t) !== 'ready') && (
        <div className="clt-tool-notes">
          {tools.filter((t) => toolButtonState(t) !== 'ready').map((t) => {
            const state = toolButtonState(t);
            return (
              <div className="clt-tool-note" key={t.id} data-tool={t.id}>
                <AiMark tool={t.id} size={12} />
                <span className="clt-tool-hint" id={`clt-hint-${t.id}`}>
                  {state === 'manual' && MANUAL_INSTALL_URLS[t.id] !== undefined
                    ? <>{t.label} は未導入です。<a href={MANUAL_INSTALL_URLS[t.id]} target="_blank" rel="noreferrer">導入手順を見る</a></>
                    : `${t.label}: ${toolButtonHint(t)}`}
                </span>
                {state === 'installable' && installingTool === t.id && (
                  // I2: もう一方が connected 中でも、導入中のツールにはここで進捗を出す
                  // （全体 phase を占有しないため大画面の「導入中…」に頼れない）。
                  <span className="clt-install-progress">
                    <span className="status-spinner" aria-hidden="true" /> 導入中…
                  </span>
                )}
                {state === 'installable' && installingTool !== t.id && (
                  <button
                    type="button"
                    className="clt-install-btn"
                    disabled={installingTool !== null}
                    onClick={() => void handleInstall(t.id)}
                  >
                    インストール
                  </button>
                )}
                {state === 'unverified' && (
                  <button type="button" className="btn-ghost" disabled={rechecking} onClick={() => void handleRecheck()}>
                    再確認
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* 使えるようになったら畳む（狭い右の列で端末の行を空けるため。端末そのものが「使える」を示す）。 */}
      {readiness && !readiness.ready && (
        <section className="clt-ready" aria-label="AI を使うまで">
          <ol className="clt-ready-steps">
            {readiness.steps.map((step) => <li key={step.label} data-state={step.state}>{step.label}</li>)}
          </ol>
          <p className="clt-note" role="status">{readiness.message}</p>
          <p className="clt-note">動画とサムネを AI に頼むには、この AI タブが必要です（スライドは「貼り付け」でも頼めます）。</p>
          <button type="button" className="btn btn-secondary clt-setup-open" onClick={() => setSetupOpen(true)}>AI の準備を開く</button>
        </section>
      )}
      {setupOpen && <AiSetupDialog onClose={() => void closeSetup(false)} onFinish={() => void closeSetup(true)} />}
      {phase === 'need-login' && (
        <div className="clt-setup clt-actions">
          <button type="button" className="btn-primary" onClick={handleLoginOpen}>ログインする</button>
        </div>
      )}
      {(phase === 'connected' || phase === 'exited') && purpose === 'login' && (
        <div className="clt-actions">
          <button type="button" className="btn-primary" disabled={switching} onClick={() => void handleLoginDone()}>ログインできたので始める</button>
        </div>
      )}
      {/* Antigravity の起動の注意（最初の短い返事）は、サーバーの prepare の notes で下に出る。 */}
      {wantTool === 'codex' && (
        <p className="clt-note">
          初回だけ Codex が英語で確認を出します（このフォルダを信頼しますか）。Enter を押せば進めます。
        </p>
      )}
      {notes.map((n) => (
        <p className="clt-note clt-note-warn" key={n}>{n}</p>
      ))}
      {removedEnv.length > 0 && (
        <p className="clt-env-note">
          課金保護のため {removedEnv.join(', ')} を外して起動しました（戻すには SME_ALLOW_API_KEY=1）
        </p>
      )}
      {error !== null && <p className="sme-error">{error}</p>}
      {phase === 'checking' && <p className="hint">AI の状態を確認しています…</p>}
      {phase === 'need-install' && (
        <p className="hint">上のボタンから使いたい AI を導入してください。</p>
      )}
      {phase === 'install-failed' && (
        <div className="clt-setup">
          <p className="clt-install-manual">
            導入がうまくいきませんでした。ターミナルで <code>npm install -g @anthropic-ai/claude-code</code> を実行してください
          </p>
        </div>
      )}
      {phase === 'installing' && (
        <div className="clt-installing">
          <span className="status-spinner" aria-hidden="true" /> 導入中…
          <pre className="clt-install-log">{installLog.join('\n')}</pre>
        </div>
      )}
      {(phase === 'connected' || phase === 'exited' || phase === 'takeover') && (
        <>
          {voiceNoteEnabled && <div className="clt-voice">
            <VoiceNoteButton disabled={phase !== 'connected' || purpose === 'login'} onText={pasteVoiceNote} onError={setError}
              hint="入力欄に貼るだけ・送信は Enter" />
          </div>}
          {/* ドロップは xterm の外側の枠で受ける（xterm 自身はファイルのドロップを扱わない。
              受けないと画面全体の既定動作抑止に吸われ、何も起きない）。 */}
          <div
            className={dropHover ? 'clt-term-frame is-drop' : 'clt-term-frame'}
            onDragEnter={(event) => {
              if (!hasDroppedFiles(event.dataTransfer)) return;
              event.preventDefault(); event.stopPropagation();
              setDropHover(phase === 'connected' && !attaching);
            }}
            onDragOver={(event) => {
              if (!hasDroppedFiles(event.dataTransfer)) return;
              event.preventDefault(); event.stopPropagation();
              event.dataTransfer.dropEffect = phase === 'connected' && !attaching ? 'copy' : 'none';
            }}
            onDragLeave={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
              setDropHover(false);
            }}
            onDrop={(event) => {
              if (!hasDroppedFiles(event.dataTransfer)) return;
              event.preventDefault(); event.stopPropagation();
              setDropHover(false);
              if (phase === 'connected') void handleDropFiles(Array.from(event.dataTransfer.files));
            }}
          >
            <div
              className="clt-term"
              data-testid="claude-terminal"
              /* 枠の地色は端末の配色と同じ出所から取る。CSS 側に色を書くと light/dark の
                 2 値が styles.css と shared/terminalColors.ts に二重定義になり、
                 ライトテーマで白い端末のまわりに黒い額縁が出る（G-4 実測）。 */
              style={{ background: terminalColorsFor(theme).background }}
            >
              {/* xterm は余白の内側のこの箱へ開く。FitAddon は親の高さ・幅（box-sizing:border-box では余白込み）から
                  行数・桁数を出し、親の余白は引かないので、余白のある .clt-term へ直接開くと最下行が下端で切れていた。 */}
              <div className="clt-term-host" ref={hostRef} />
            </div>
            {dropHover && <div className="clt-drop-hint" aria-hidden="true">ここで離すと、ファイルを AI に渡します</div>}
          </div>
          {attaching && <p className="hint">ファイルを AI に渡しています…</p>}
          {phase === 'exited' && (
            <div className="clt-exit">
              {purpose === 'login'
                ? <p>{currentLabel(actualTool ?? wantTool)} のログインの画面が閉じました。ログインできたら「ログインできたので始める」を押してください。</p>
                : <p>{currentLabel(actualTool ?? wantTool)} が終了しました。</p>}
              <button type="button" onClick={() => dispatch({ type: 'restart' })}>{purpose === 'login' ? 'もう一度ログインする' : '再起動する'}</button>
            </div>
          )}
          {phase === 'takeover' && (
            <div className="clt-exit">
              {/* Minor 1: 原因ごとに文言を分ける（takeover=別タブに端末を奪われた／
                  stale=別タブでのツール切替でこの接続が無効になった）。
                  再接続ボタンはどちらの場合も同じものを出し続ける。 */}
              <p>
                {takeoverReason === 'stale'
                  ? '別のタブで AI ツールが切り替えられたため、この接続は無効になりました。'
                  : '別のタブでターミナルが開かれたため、このタブは切断されました。'}
              </p>
              <button type="button" onClick={() => dispatch({ type: 'restart' })}>このタブで開き直す</button>
            </div>
          )}
        </>
      )}
      {phase === 'starting' && <p className="hint">{currentLabel(wantTool)} に接続しています…</p>}
      {phase === 'failed' && (
        <div className="clt-exit">
          <p>{error ?? 'AI への接続に失敗しました。'}</p>
          <button type="button" onClick={() => dispatch({ type: 'restart' })}>もう一度接続する</button>
        </div>
      )}
    </div>
  );
}
