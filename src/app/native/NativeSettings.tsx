/**
 * 設定の全画面（Orca の型 O1、2026-12-01）。旧い小窓の中身を、左 240px の一覧＋右の節の並びへ振り分けた。
 * - 左: 「編集に戻る」（ホームから開いたら「ホームに戻る」）、検索欄、小見出しつきの節（一般＝表示・知らせと音・AI、
 *   編集＝タイムライン・再生・ショートカット、そのほか＝素材置場・プラグイン・ヘルプ）。押すとその節まで送る。
 * - 右: 最大幅 760px。節は見出し 15px＋説明 13px、行は「名前＋説明／右に操作」で、行の間に境目。
 * - 検索は名前と説明の部分一致で節と行を絞る（settingsCatalog.filterSettings）。
 * - 窓いっぱいに重ねるだけで、後ろの画面（再生位置・選択）は作り直さない。閉じると開く前の焦点に戻す。
 * 監査は今までどおり role=dialog「設定」の中で操作を探すので、操作の名前（スイッチ・ボタン・選択）は旧い小窓と同じにした。
 * 値はこの Mac の localStorage に保存される（テーマと同じ方式）。
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { useFocusTrap } from '../useFocusTrap';
import type { ThemePreference } from '../../core/theme';
import type { EditorPrefs } from '../layout/editorPrefs';
import { saveVoiceNoteEnabled, useVoiceNoteEnabled } from '../layout/voiceNotePref';
import { saveEditStyle, saveProMode, useEditStyle, useProMode } from '../layout/editStylePref';
import { editNotesUiInstalled } from './editNotesUi';
import { trackLayoutInstalled } from './trackPlacement';
import { NativeSegmented } from './NativeSegmented';
import { NativeEditButtonSettings } from './NativeEditButtonSettings';
import { NativeSwitch } from './NativeSwitch';
import { isEscape } from './keyboard';
import { PluginSettings } from './paidPlugin/PluginSettings';
import { saveWindowGlass, useWindowGlass, windowGlassSupported } from './windowGlass';
import { saveFpsMeter, useFpsMeter } from './fpsMeter';
import { fetchLibrary } from './library/libraryApi';
import type { SettingsTarget } from './appCommands';
import { filterSettings, settingsRow, SETTINGS_GROUPS, SETTINGS_ROWS, SETTINGS_SECTIONS, type SettingsFilter, type SettingsSectionId } from './settings/settingsCatalog';

/** 調べ物の提供元の設定の節（src/app/native/<フォルダ>/researchSettings.tsx）。無い配布物では何も出ない。 */
const RESEARCH_SETTINGS = Object.entries(import.meta.glob('./*/researchSettings.tsx', { eager: true }) as Record<string, { default?: ComponentType }>)
  .sort(([a], [b]) => a.localeCompare(b)).flatMap(([, module]) => (module.default ? [module.default] : []));

export interface NativeSettingsPageProps {
  prefs: EditorPrefs; onPrefs(next: EditorPrefs): void; themePreference: ThemePreference; onTheme(pref: ThemePreference): void;
  /** 渡さない画面（ホーム）では「一覧を見る」「キーを変える」を押せない（編集画面で使える旨を出す）。 */
  onOpenShortcuts?(): void; onOpenKeymapEditor?(): void;
  onOpenHelp(topicId?: 'layout'): void; onClose(): void;
  /** null＝並びを選べない画面（確認タブ・ホーム）。 */
  panelLayout: 'tall-dock' | 'standard' | null; onPanelLayout?(next: 'tall-dock' | 'standard'): void;
  /** 並びを選べない理由（編集タブが追加の編集配置の時）。あれば「右パネル」「タイムライン」を、今の選択を見せたまま無効にして注記を出す。 */
  panelLayoutNote?: string;
  /** 図鑑を重ねている間は、設定の状態を保ったまま操作とフォーカスの巡回を休止する。 */
  covered?: boolean;
  showPluginSettings?: boolean;
  beforePluginRestart?: () => Promise<boolean>;
  editNotesEnabled?: boolean;
  trackLayoutEnabled?: boolean;
  /** 左上の戻るボタンの文字（ホームから開いた時は「ホームに戻る」）。 */
  backLabel?: string;
  /** 開いた時に送る節・行（⌘K の設定の項目・帯の歯車）。 */
  target?: SettingsTarget;
  /** 「はじめの案内」を出す。渡さない時は行を出さない。 */
  onOpenOnboarding?(): void;
}

const NOTE_ID = 'native-panel-layout-note';
const FilterContext = createContext<SettingsFilter | null>(null);

/** 1 行: 左に名前（13px・小見出し h3）と説明（11.5px 補助色）、右に操作。検索に当たらない時は隠す。 */
function Row({ id, children, label, desc, block = false }: { id: string; children?: ReactNode; label?: ReactNode; desc?: ReactNode; block?: boolean }) {
  const filter = useContext(FilterContext);
  const def = settingsRow(id);
  const hidden = !!filter && !filter.rows.has(id);
  const name = label ?? def?.label, text = desc === undefined ? def?.desc : desc;
  return <div className={block ? 'nsp-row nsp-row-block' : 'nsp-row'} data-settings-row={id} hidden={hidden}>
    {(name || text) && <div className="nsp-row-text">{name && <h3 className="nsp-row-name">{name}</h3>}{text && <span className="nsp-row-desc">{text}</span>}</div>}
    {children !== undefined && <div className="nsp-row-control">{children}</div>}
  </div>;
}

/** 節の囲い。region の名前は節の名前（監査が「タイムライン」「再生」などで探す）。plugins は中の PluginSettings が同じ名前の region を持つので、囲いは名前を付けない。 */
function Section({ id, children }: { id: SettingsSectionId; children: ReactNode }) {
  const filter = useContext(FilterContext);
  const def = SETTINGS_SECTIONS.find(section => section.id === id)!;
  const named = id !== 'plugins';
  return <div className="nsp-section" id={`nsp-section-${id}`} data-settings-section={id} role={named ? 'region' : undefined} aria-labelledby={named ? `nsp-title-${id}` : undefined}
    hidden={!!filter && !filter.sections.has(id)}>
    <h2 id={`nsp-title-${id}`} className="nsp-section-title">{def.title}</h2>
    <p className="nsp-section-desc">{def.desc}</p>
    <div className="nsp-rows">{children}</div>
  </div>;
}

function LibraryLocation() {
  const [directory, setDirectory] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void fetchLibrary(controller.signal).then(listing => { if (!controller.signal.aborted) setDirectory(listing.directory || null); })
      .catch(() => { if (!controller.signal.aborted) setDirectory(null); });
    return () => controller.abort();
  }, []);
  return <span className="nsp-path" title={directory ?? undefined}>{directory === undefined ? '読み込んでいます…' : directory ?? '場所を読めませんでした'}</span>;
}

export function NativeSettingsPage({ prefs, onPrefs, themePreference, onTheme, onOpenShortcuts, onOpenKeymapEditor, onOpenHelp, onClose, panelLayout, onPanelLayout, panelLayoutNote,
  covered = false, showPluginSettings = true, beforePluginRestart, editNotesEnabled = editNotesUiInstalled,
  trackLayoutEnabled = trackLayoutInstalled, backLabel = '編集に戻る', target, onOpenOnboarding }: NativeSettingsPageProps) {
  const root = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), main = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<SettingsSectionId>(() => (target?.row ? settingsRow(target.row)?.section : undefined) ?? (target?.section as SettingsSectionId | undefined) ?? 'display');
  const [flash, setFlash] = useState<string | null>(null);
  const interaction = useRef({ onClose, covered, query }); interaction.current = { onClose, covered, query };
  useFocusTrap(root, !covered);
  useLayoutEffect(() => { root.current?.toggleAttribute('inert', covered); }, [covered]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    search.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (interaction.current.covered || !isEscape(event)) return;
      // ⌘K の検索窓を重ねている時の Esc は検索窓だけを閉じる。
      if ((event.target as Element | null)?.closest?.('.cmdk')) return;
      event.stopPropagation();
      // 検索の文字があれば、最初の Esc は文字を消すだけ（設定は閉じない）。
      if (interaction.current.query && document.activeElement === search.current) { setQuery(''); return; }
      interaction.current.onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); previous?.focus?.(); };
  }, []);
  const set = (patch: Partial<EditorPrefs>) => onPrefs({ ...prefs, ...patch });
  const voiceNote = useVoiceNoteEnabled();
  const editStyle = useEditStyle(), proMode = useProMode();
  const windowGlass = useWindowGlass(), glassAvailable = windowGlassSupported();
  const fpsMeter = useFpsMeter();

  // 今の画面で描いている行（検索で、描いていない行に当てない）。
  const available = useMemo(() => new Set(SETTINGS_ROWS.map(row => row.id).filter(id =>
    (id !== 'research' || RESEARCH_SETTINGS.length > 0)
    && (id !== 'pro-mode' || trackLayoutEnabled)
    && (id !== 'pro-pure' || (trackLayoutEnabled && proMode))
    && (id !== 'edit-buttons' || (trackLayoutEnabled && proMode))
    && (id !== 'onboarding' || !!onOpenOnboarding)
    && (id !== 'window-glass' || glassAvailable))), [trackLayoutEnabled, proMode, onOpenOnboarding, glassAvailable]);
  const filter = useMemo(() => query.trim() ? filterSettings(query, available) : null, [query, available]);
  const sectionShown = (id: SettingsSectionId) => !filter || filter.sections.has(id);

  const jumpTo = (section: SettingsSectionId) => {
    setActive(section);
    document.getElementById(`nsp-section-${section}`)?.scrollIntoView?.({ block: 'start' });
  };
  // 開いた時の行・節へ送る。行は照らし（動きなしの面）、最初の操作に焦点を移す。
  useEffect(() => {
    if (!target?.row && !target?.section) return;
    const row = target.row ? [...root.current?.querySelectorAll<HTMLElement>('[data-settings-row]') ?? []].find(element => element.dataset.settingsRow === target.row) : null;
    if (row) {
      row.scrollIntoView?.({ block: 'center' });
      row.querySelector<HTMLElement>('input,button,select,[tabindex]:not([tabindex="-1"])')?.focus({ preventScroll: true });
      setFlash(target.row ?? null); row.setAttribute('data-flash', '');
      const timer = window.setTimeout(() => { setFlash(null); row.removeAttribute('data-flash'); }, 1600);
      return () => { window.clearTimeout(timer); row.removeAttribute('data-flash'); };
    }
    if (target.section) document.getElementById(`nsp-section-${target.section}`)?.scrollIntoView?.({ block: 'start' });
    return undefined;
  }, [target]);
  // 送った先の節を、一覧の選択に映す（上から見て最初に見えている節）。
  const onScroll = () => {
    const host = main.current; if (!host) return;
    const top = host.getBoundingClientRect().top + 24;
    let current: SettingsSectionId | null = null;
    for (const element of host.querySelectorAll<HTMLElement>('[data-settings-section]:not([hidden])')) {
      if (element.getBoundingClientRect().top <= top) current = element.dataset.settingsSection as SettingsSectionId;
    }
    if (current && current !== active) setActive(current);
  };
  const noResults = !!filter && filter.rows.size === 0;
  const shortcutsHint = '編集画面で使えます。';

  return <FilterContext.Provider value={filter}>
    <div ref={root} className="nsp" role="dialog" aria-modal="true" aria-label="設定" data-flash-row={flash ?? undefined}>
      <nav className="nsp-nav" aria-label="設定の項目">
        <button type="button" className="nsp-back" onClick={onClose}><Icon name="chevron-left" size={16} />{backLabel}</button>
        <label className="nsp-search"><Icon name="search" />
          <input ref={search} type="search" role="searchbox" aria-label="設定を検索" placeholder="設定を検索" value={query}
            onChange={event => setQuery(event.target.value)} /></label>
        {SETTINGS_GROUPS.map(group => <div key={group.id} className="nsp-group">
          <div className="nsp-group-title">{group.title}</div>
          {SETTINGS_SECTIONS.filter(section => section.group === group.id).map(section =>
            <button key={section.id} type="button" className="nsp-nav-item" aria-current={active === section.id && sectionShown(section.id) ? 'true' : undefined}
              disabled={!sectionShown(section.id)} onClick={() => jumpTo(section.id)}>
              <Icon name={section.icon} size={16} /><span>{section.title}</span>
            </button>)}
        </div>)}
        <p className="nsp-nav-note">この Mac に保存されます</p>
      </nav>
      <div ref={main} className="nsp-main" onScroll={onScroll}>
        <button type="button" className="btn-ghost native-header-icon nsp-close" aria-label="閉じる" data-tooltip="閉じる" data-shortcut="Esc" onClick={onClose}><Icon name="x" /></button>
        <div className="nsp-content">
          {noResults && <p className="nsp-empty" role="status">「{query.trim()}」に当たる設定はありません。</p>}
          <Section id="display">
            <Row id="theme"><NativeSegmented label="テーマ" items={[{ value: 'system', label: 'システム' }, { value: 'light', label: 'ライト' }, { value: 'dark', label: 'ダーク' }] as const} value={themePreference} onChange={onTheme} /></Row>
            <Row id="density"><NativeSegmented label="密度" items={[{ value: 'compact', label: 'コンパクト' }, { value: 'standard', label: '標準' }] as const} value={prefs.density} onChange={density => set({ density })} /></Row>
            <Row id="reduce-motion"><NativeSwitch label="アニメーションを減らす" checked={prefs.reduceMotion} onChange={reduceMotion => set({ reduceMotion })} /></Row>
            {glassAvailable && <Row id="window-glass"><NativeSwitch label="背景を透かす" checked={windowGlass} onChange={saveWindowGlass} /></Row>}
            <Row id="fps-meter"><NativeSwitch label="FPS メーターを出す" checked={fpsMeter} onChange={saveFpsMeter} /></Row>
          </Section>
          <Section id="sound">
            <Row id="sound-enabled"><NativeSwitch label="操作音" checked={prefs.sound.enabled} onChange={enabled => set({ sound: { ...prefs.sound, enabled } })} /></Row>
            <Row id="sound-kind"><NativeSegmented label="音の種類" disabled={!prefs.sound.enabled} items={[{ value: 'soft', label: '控えめ' }, { value: 'standard', label: '標準' }] as const} value={prefs.sound.kind} onChange={kind => set({ sound: { ...prefs.sound, kind } })} /></Row>
          </Section>
          <Section id="ai">
            <Row id="voice-note" desc={editNotesEnabled ? '話した文をこの Mac の中で文字にして、AI の入力欄と、仕上げの指示の入力欄に入れます。ほかの音声入力アプリを使うなら不要です。' : '話した文をこの Mac の中で文字にして、AI の入力欄に入れます。ほかの音声入力アプリを使うなら不要です。'}>
              <NativeSwitch label={editNotesEnabled ? '声で入力（AI の端末・編集指示）' : '声で入力（AI の端末）'} checked={voiceNote} onChange={saveVoiceNoteEnabled} /></Row>
            {RESEARCH_SETTINGS.length > 0 && <Row id="research" block>{RESEARCH_SETTINGS.map((Research, index) => <Research key={index} />)}</Row>}
          </Section>
          <Section id="timeline">
            <Row id="dock-layout"><NativeSegmented role="group" label="右パネル" describedBy={panelLayoutNote ? NOTE_ID : undefined} disabled={panelLayout === null || !!panelLayoutNote}
              items={[{ value: 'standard', label: 'ふつう' }, { value: 'tall-dock', label: '縦長' }] as const}
              value={panelLayout ?? 'standard'} onChange={value => onPanelLayout?.(value)} /></Row>
            <Row id="timeline-layout" desc={panelLayoutNote ? <span id={NOTE_ID}>{panelLayoutNote}</span> : undefined}>
              <NativeSegmented role="group" label="タイムライン" describedBy={panelLayoutNote ? NOTE_ID : undefined} disabled={panelLayout === null || !!panelLayoutNote}
                items={[{ value: 'tall-dock', label: 'ふつう' }, { value: 'standard', label: '全幅' }] as const}
                value={panelLayout ?? 'standard'} onChange={value => onPanelLayout?.(value)} /></Row>
            <Row id="snap"><NativeSwitch label="スナップを最初から ON" checked={prefs.snapDefault} onChange={snapDefault => set({ snapDefault })} /></Row>
            {trackLayoutEnabled && <Row id="pro-mode" desc={<>編集タブは、トラックに並べて切る、トラック型の並びとキーの画面です。使わない時は切ると隠れます。確認・仕上げタブは変わりません。<br />編集タブではタイムラインは下、素材は左、調整は右に並びます。
              <button type="button" className="nsp-link" aria-label="編集タブの使い方を見る" onClick={() => onOpenHelp('layout')}>使い方を見る</button></>}>
              <NativeSwitch label="編集タブを出す" checked={proMode} onChange={saveProMode} /></Row>}
            {trackLayoutEnabled && proMode && <Row id="pro-pure" desc="「カットした部分」の行を隠し、トラック名は段を広げた時だけ出します。この設定は古い版のアプリでは Harness の配置として読まれます。">
              <NativeSwitch label="Harness の追加表示を出さない" checked={editStyle === 'track-only'} onChange={pure => saveEditStyle(pure ? 'track-only' : 'track')} /></Row>}
            {trackLayoutEnabled && proMode && <Row id="edit-buttons" block label="" desc={null}><NativeEditButtonSettings /></Row>}
          </Section>
          <Section id="playback">
            <Row id="shuttle-max"><NativeSegmented label="J / L 連打の最高速度" items={[{ value: '4', label: '4×' }, { value: '8', label: '8×' }] as const} value={String(prefs.shuttleMax) as '4' | '8'} onChange={value => set({ shuttleMax: value === '4' ? 4 : 8 })} /></Row>
            <Row id="safe-area"><NativeSwitch label="セーフエリアを表示" checked={prefs.safeArea} onChange={safeArea => set({ safeArea })} /></Row>
          </Section>
          <Section id="shortcuts">
            <Row id="shortcut-list" desc={onOpenShortcuts ? undefined : shortcutsHint}><button type="button" className="btn-secondary" aria-keyshortcuts="?" disabled={!onOpenShortcuts}
              onClick={() => { onClose(); onOpenShortcuts?.(); }}><kbd className="native-key" aria-hidden="true">?</kbd>すべてのキー</button></Row>
            <Row id="keymap" desc={onOpenKeymapEditor ? undefined : shortcutsHint}><button type="button" className="btn-secondary" disabled={!onOpenKeymapEditor}
              onClick={() => { onClose(); onOpenKeymapEditor?.(); }}>キーを変更</button></Row>
          </Section>
          <Section id="library">
            <Row id="library-location"><LibraryLocation /></Row>
          </Section>
          <Section id="plugins">
            <Row id="plugin-list" block>{showPluginSettings && <PluginSettings beforeRestart={beforePluginRestart} />}</Row>
          </Section>
          <Section id="help">
            <Row id="help"><button type="button" className="btn-secondary" onClick={() => { onClose(); onOpenHelp(); }}>使い方を見る</button></Row>
            {onOpenOnboarding && <Row id="onboarding"><button type="button" className="btn-secondary" onClick={() => { onClose(); onOpenOnboarding(); }}>案内を出す</button></Row>}
          </Section>
        </div>
      </div>
    </div>
  </FilterContext.Provider>;
}
