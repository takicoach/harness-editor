import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AiTerminal } from '../panels/AiTerminal';
import type { AiFocusHandle } from '../useAiFocus';

/**
 * AI タブの端末を、編集画面の作り直し（案件ごとの `key`）の外で持つ仕組み（2026-11-18 計画 project-switch-loading の Task 2）。
 *
 * 編集画面は案件を替えるたびに丸ごと作り直す。端末（AiTerminal）をその中に置くと、作り直しのたびに xterm を作り直し、
 * 道具の確認 → 起動の確認 → 接続 → 過去の出力の受け取り、の間（数百ミリ秒）端末が空になる。
 * そこで端末そのものは NativeApp に置いた箱（host）の中へ portal で描き、編集画面は「受け口」（AiTerminalSlot）を置くだけにする。
 * 受け口が付くと箱をその中へ移す。切り替えでは、古い画面の受け口が外れるのと新しい画面の受け口が付くのが同じ描画の中で起きるので、
 * 箱は消えずに移るだけで、端末は作り直されず中身も見えたまま。
 * どの受け口も付いていない（AI タブを閉じた・ホームへ戻った）時は、今までどおり端末を外す（接続を閉じる）。
 */
interface Claim { slot: HTMLElement; focus: { readonly current: AiFocusHandle } }
interface Dock { claim(claim: Claim): () => void; hold(slot: HTMLElement): () => void; restart(): void }
const DockContext = createContext<Dock | null>(null);

export function AiTerminalDock({ children }: { children: ReactNode }) {
  const host = useMemo(() => { const element = document.createElement('div'); element.className = 'native-ai-terminal-host'; return element; }, []);
  const claims = useRef<Claim[]>([]), lastFocus = useRef<{ readonly current: AiFocusHandle } | null>(null);
  const [open, setOpen] = useState(false), [generation, setGeneration] = useState(0);
  // 端末は起動・切替の時に focus.beat() を読む（その画面を主画面にする）。今付いている受け口の画面を読むよう、中身を差し替えずに読み口だけ渡す。
  const focus = useMemo<AiFocusHandle>(() => {
    const current = () => (claims.current.at(-1)?.focus ?? lastFocus.current)!.current;
    return { get pageId() { return current().pageId; }, get screen() { return current().screen; }, beat: () => current().beat() };
  }, []);
  const dock = useMemo<Dock>(() => ({
    claim(claim) {
      claims.current.push(claim); lastFocus.current = claim.focus;
      claim.slot.appendChild(host); setOpen(true);
      return () => {
        claims.current = claims.current.filter(item => item !== claim);
        // 外れた受け口が箱を持っていて、ほかに付いている受け口があればそちらへ移す（同時に 2 つ付くのは描画の途中だけ）。
        const next = claims.current.at(-1);
        if (next && host.parentNode === claim.slot) next.slot.appendChild(host);
        // 同じ描画の中で新しい受け口が付けば、ここで false にしても最後は true になり、端末は外れない。
        setOpen(claims.current.length > 0);
      };
    },
    // 読み込みの間の預かり。今まで付いていた受け口の画面のまま、見えない箱で端末を持つ。端末がまだ一度も無ければ何もしない（起動しない）。
    hold(slot) {
      const focus = lastFocus.current;
      return focus ? this.claim({ slot, focus }) : () => undefined;
    },
    restart() { setGeneration(value => value + 1); },
  }), [host]);
  return <DockContext.Provider value={dock}>{children}{open && createPortal(<AiTerminal key={generation} focus={focus} />, host)}</DockContext.Provider>;
}

/**
 * 端末を出す場所。`terminalKey` が変わると端末を作り直す（編集指示の最初の依頼で AI を起動した時。今までの `key` と同じ）。
 * AiTerminalDock の外（画面の試験など）では、今までどおりここに端末を直接置く。
 */
export function AiTerminalSlot({ focus, terminalKey = 0 }: { focus: AiFocusHandle; terminalKey?: number }) {
  const dock = useContext(DockContext);
  const slot = useRef<HTMLDivElement>(null), focusRef = useRef(focus);
  focusRef.current = focus;
  // 描画の直後（塗る前）に箱を受け取る。useEffect だと、古い受け口が外れてから塗られるまでの 1 コマ、端末が見えなくなる。
  useLayoutEffect(() => (dock && slot.current ? dock.claim({ slot: slot.current, focus: focusRef }) : undefined), [dock]);
  const seenKey = useRef(terminalKey);
  useEffect(() => { if (dock && terminalKey !== seenKey.current) { seenKey.current = terminalKey; dock.restart(); } }, [dock, terminalKey]);
  if (!dock) return <AiTerminal key={terminalKey} focus={focus} />;
  return <div ref={slot} className="native-ai-terminal-slot" />;
}

/**
 * 読み込みの間だけ端末を預かる見えない受け口（ホームで AI を開いたまま初めて案件を開く時、作業画面の塊を読む間）。
 * 前の受け口が外れるのと同じ描画で付くので、端末を外さず（つなぎ直さず）、次の受け口が付けばそちらへ移る。
 */
export function AiTerminalHold() {
  const dock = useContext(DockContext);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (dock && slot.current ? dock.hold(slot.current) : undefined), [dock]);
  return <div ref={slot} className="native-ai-terminal-hold" hidden />;
}
