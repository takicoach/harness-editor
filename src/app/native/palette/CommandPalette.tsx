/**
 * ⌘K の検索窓（Orca の型 O13、2026-12-01）。中央上に幅 560px の窓、上に検索欄、下に小見出しつきの結果。
 * ↑↓ で選び、↵ で実行、esc で閉じる。部品は自前（cmdk は入れない）。窓の出入りに動きは付けない。
 * - 開くキー: ⌘K（Windows は Ctrl+K）と ⌘P。編集画面でどちらかが操作に割り当てられている時は割り当てを優先し、空いている方で開く。
 * - openCommandPalette()（appCommands.ts）でも開く（作業画面の「…」の「検索窓を開く」。両方のキーが割り当てられていても開ける）。
 * 中身は画面ごとに渡す（items は開いた時に 1 回作る。案件など読み込みが要る物は loadMore で後から足す）。
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../../Icon';
import { KeyCombo } from '../../ui/KeyCombo';
import { useFocusTrap } from '../../useFocusTrap';
import { isModChord, OPEN_COMMAND_PALETTE_EVENT, useAppCommand } from '../appCommands';
import { filterPalette, flattenPalette, movePaletteIndex, type PaletteItem } from './paletteModel';

export interface CommandPaletteProps {
  /** 開いた時に作る結果の元。 */
  items(): PaletteItem[];
  /** 読み込みが要る結果（案件の一覧など）。開いた時に 1 回呼ぶ。 */
  loadMore?(signal: AbortSignal): Promise<PaletteItem[]>;
  /** ⌘K が画面の操作に割り当てられている（その時は ⌘K で開かず、割り当てへ通す）。 */
  modKTaken?: boolean;
  /** ⌘P が画面の操作に割り当てられている（その時は ⌘P で開かず、割り当てへ通す）。 */
  modPTaken?: boolean;
}

export function CommandPalette({ items, loadMore, modKTaken = false, modPTaken = false }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const latest = useRef({ modKTaken, modPTaken }); latest.current = { modKTaken, modPTaken };
  useAppCommand(OPEN_COMMAND_PALETTE_EVENT, () => setOpen(true));
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const k = isModChord(event, 'k') && !latest.current.modKTaken, p = isModChord(event, 'p') && !latest.current.modPTaken;
      if (!k && !p) return;
      event.preventDefault();
      setOpen(value => !value);
    };
    // 取り込みの段で聞く: 入力欄の中でも開ける。割り当てられているキーは見送るので、割り当ての処理は今までどおり届く。
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  if (!open) return null;
  return <PaletteWindow items={items} loadMore={loadMore} onClose={() => setOpen(false)} />;
}

function PaletteWindow({ items, loadMore, onClose }: Omit<CommandPaletteProps, 'modKTaken' | 'modPTaken'> & { onClose(): void }) {
  const [base] = useState(items);
  const [more, setMore] = useState<PaletteItem[]>([]);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const listId = useId();
  useFocusTrap(root);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { if (previous?.isConnected) previous.focus?.(); };
  }, []);
  // 開いた時の 1 回だけ読む（親は描くたびに新しい関数を渡すので、依存にすると読み直し続ける）。
  const [load] = useState(() => loadMore);
  useEffect(() => {
    if (!load) return undefined;
    const controller = new AbortController();
    void load(controller.signal).then(value => { if (!controller.signal.aborted) setMore(value); }).catch(() => { /* 読めない時は今ある結果だけ */ });
    return () => controller.abort();
  }, [load]);
  const sections = useMemo(() => filterPalette([...base, ...more], query), [base, more, query]);
  const flat = useMemo(() => flattenPalette(sections), [sections]);
  const selected = flat[Math.min(index, flat.length - 1)];
  const optionId = (item: PaletteItem) => `${listId}-${item.group}-${item.id}`.replace(/[^\w-]/g, '_');
  useEffect(() => {
    if (selected) document.getElementById(optionId(selected))?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    // 窓が消えて焦点が戻ってから実行する（操作のキーは、焦点が入力欄やダイアログの中だと読まれない）。
    window.setTimeout(() => item.run(), 0);
  };
  const keyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key === 'Enter') { event.preventDefault(); run(selected); return; }
    const next = movePaletteIndex(event.key, Math.min(index, flat.length - 1), flat.length);
    if (next === null || event.key === 'Home' || event.key === 'End') return;
    event.preventDefault();
    setIndex(next);
  };
  return <div className="cmdk-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={root} className="cmdk" role="dialog" aria-modal="true" aria-label="検索窓" onKeyDown={keyDown}>
      <div className="cmdk-search">
        <Icon name="search" />
        <input ref={input} className="cmdk-input" role="combobox" aria-label="操作・設定・案件・素材を探す" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={selected ? optionId(selected) : undefined} aria-autocomplete="list" placeholder="操作・設定・案件・素材を探す"
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }} />
        <KeyCombo keys="esc" className="cmdk-esc" />
      </div>
      <div className="cmdk-list" id={listId} role="listbox" aria-label="結果">
        {!flat.length && <p className="cmdk-empty" role="status">当たる物がありません</p>}
        {sections.map(section => <div key={section.group} className="cmdk-group" role="group" aria-label={section.title}>
          <div className="cmdk-group-title" aria-hidden="true">{section.title}</div>
          {section.items.map(item => <div key={item.id} id={optionId(item)} className="cmdk-item" role="option" aria-selected={item === selected}
            onMouseMove={() => { const at = flat.indexOf(item); if (at !== index) setIndex(at); }} onClick={() => run(item)}>
            {item.icon && <Icon name={item.icon} className="cmdk-item-icon" />}
            <span className="cmdk-item-label">{item.label}</span>
            {item.hint && <span className="cmdk-item-hint">{item.hint}</span>}
            {item.keys && <KeyCombo keys={item.keys} className="cmdk-item-keys" />}
          </div>)}
        </div>)}
      </div>
    </div>
  </div>;
}
