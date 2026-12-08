// src/app/layout/editStylePref.ts
/**
 * 編集タブ（トラック配置）の見た目の選択と、プロモードの入切。この Mac の localStorage（sme-edit-style-v1）に保存し、開いている画面へすぐ効かせる。
 * 編集タブは常にトラック配置（2026-11-29 段 5 で Harness 配置を外した）。選べるのは「Harness の追加表示を出さない」（track-only）だけ。
 * 確認・仕上げタブには効かない（Harness の並びとキーのまま。D8）。
 * 編集タブを出すか（旧称プロモード）。0.9.0 から既定は出す。切にできるのは設定の「編集タブを出す」で明示した時だけ（editTab.by = user）。
 * 0.9.0 より前の pro は自動でも書かれていて明示と区別できないので読まない。旧い社内版のために、スイッチは pro にも同じ値を書く。
 * 保存値 harness（旧い版の Harness 配置）は消さずに残し、読む時はトラック配置にする（旧い版のアプリが開いた時はそのまま Harness）。
 */
import { useMemo, useSyncExternalStore } from 'react';
import { blockedEditButtonAreas, mergeEditButtons, parseEditButtons, preferenceRecord, type EditButtonSettings } from './editButtonLayout';
import { trackCompatibility } from './trackCompatibility';

/** 編集タブの見た目。track-only は「Harness の追加表示を出さない」トラック配置（設計 §8）。 */
export type EditStyle = 'track' | 'track-only';
export const EDIT_STYLES: readonly EditStyle[] = ['track', 'track-only'];

const KEY = 'sme-edit-style-v1';
const CHANGED = 'sme-edit-style-pref';
// 保存値は全エディションで共通。旧い保存値は有料の互換部品が読み替える。
const STORED_STYLE: Record<EditStyle, string> = {track:'track', 'track-only':'track-only'};
function runtimeStyle(value: unknown): EditStyle | undefined {
  const stored = trackCompatibility?.layout(value) ?? value;
  return EDIT_STYLES.find(style => stored === STORED_STYLE[style]);
}
/** 保存に失敗した時だけ、この画面の間の値を持つ（書けたら捨てる）。 */
let unsaved: string | null = null;

function readPreferenceRecord(raw: string | null): Record<string, unknown> | undefined {
  if (raw === null) return undefined;
  try { return preferenceRecord(JSON.parse(raw)); }
  catch { return undefined; }
}

function preferenceVersion(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** 分かる見た目を読み、未保存・破損・未対応・旧い Harness の値はトラック配置（track）にする。 */
export function parseEditStyle(raw: string | null): EditStyle {
  const record = readPreferenceRecord(raw);
  if (!record || preferenceVersion(record.v) === undefined) return 'track';
  return runtimeStyle(record.style) ?? 'track';
}

/** 設定の「編集タブを出す」で明示した記録。形が違う物（版・作り手・型）は明示とみなさない。 */
function explicitEditTab(value: unknown): boolean | undefined {
  const record = preferenceRecord(value);
  return record && record.v === 1 && record.by === 'user' && typeof record.shown === 'boolean' ? record.shown : undefined;
}

/**
 * 編集タブを出すか。0.9.0 の設定で明示した値（editTab）があればそれ、無ければ出す。
 * 0.9.0 より前の pro（自動の書き込みと明示を区別できない）・Harness の配置・壊れた記録は出す側へ移す。
 * editTab と pro が食い違っても editTab を採る（旧い社内版の書き戻しより新版の明示を優先）。
 */
export function parseProMode(raw: string | null): boolean {
  return explicitEditTab(readPreferenceRecord(raw)?.editTab) ?? true;
}

function readPreferenceText(): string | null {
  if (unsaved !== null) return unsaved;
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function loadEditStyle(): EditStyle {
  return parseEditStyle(readPreferenceText());
}

export function loadProMode(): boolean {
  return parseProMode(readPreferenceText());
}

function savePreferences(preferences: Record<string, unknown>) {
  const raw = JSON.stringify(preferences);
  try { localStorage.setItem(KEY, raw); unsaved = null; } catch { unsaved = raw; }
  window.dispatchEvent(new Event(CHANGED));
}

export function saveEditStyle(style: EditStyle): void {
  const stored = readPreferenceRecord(readPreferenceText());
  // 編集タブの入切（pro・editTab）は新しく書かない。今ある値は ...stored で保つ（自動の切を作らない。0.9.0）。
  savePreferences({...stored, v:preferenceVersion(stored?.v) ?? 1, style:STORED_STYLE[style]});
}

/** 設定の「編集タブを出す」の入切を保存する。明示の記録（editTab）と、旧い社内版が読む pro に同じ値を書く。配置・ボタン・未知の欄は保つ。 */
export function saveProMode(pro: boolean): void {
  const stored = readPreferenceRecord(readPreferenceText());
  const style = runtimeStyle(stored?.style);
  // 旧い Harness の値・記録なしで入れた時はトラック配置を書く（読む側は同じ扱いだが、記録を今の値にそろえる）。
  // プロモードを入れるのは本人がトラック配置を選んだのと同じなので、段 4 より前の社内版でも編集タブがトラック配置になってよい。
  const trackStyle = style !== undefined ? STORED_STYLE[style] : 'track';
  savePreferences({...stored, v:preferenceVersion(stored?.v) ?? 1, style:trackStyle, pro, editTab:{v:1, shown:pro, by:'user'}});
}

function writeEditButtons(buttons: Partial<EditButtonSettings>, resetIncompatible: boolean): void {
  const stored = readPreferenceRecord(readPreferenceText());
  const style = runtimeStyle(stored?.style);
  // 配置の記録が無い時は style を書かない（読む側はトラック配置として扱う）。書くと、段 4 より前の社内版がボタン設定を保存しただけで
  // 編集タブをトラック配置で開いてしまう。旧い harness などの読めない値は ...stored でそのまま残す。
  savePreferences({...stored, ...(style ? {style:STORED_STYLE[style]} : {}), v:preferenceVersion(stored?.v) ?? 1,
    buttons:mergeEditButtons(stored?.buttons, buttons, resetIncompatible)});
}

export function saveEditButtons(buttons: Partial<EditButtonSettings>): void {
  writeEditButtons(buttons, false);
}

export function resetEditButtons(): void {
  writeEditButtons(parseEditButtons(undefined), true);
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed);
  return () => { window.removeEventListener(CHANGED, changed); window.removeEventListener('storage', changed); };
}

/** 今の配置。saveEditStyle と別ウィンドウでの保存（storage イベント）で読み直す。 */
export function useEditStyle(): EditStyle {
  return useSyncExternalStore(subscribe, loadEditStyle, () => 'track');
}

/** 今の「編集タブを出す」。saveProMode と別ウィンドウでの保存で読み直す。 */
export function useProMode(): boolean {
  return useSyncExternalStore(subscribe, loadProMode, () => true);
}

/** 配置と同じ保存レコードを購読する。値が変わるまで配列の参照を保つ。 */
export function useEditButtonPreferences() {
  const raw = useSyncExternalStore(subscribe, readPreferenceText, () => null);
  return useMemo(() => {
    const buttons = readPreferenceRecord(raw)?.buttons;
    return {settings:parseEditButtons(buttons), blockedAreas:blockedEditButtonAreas(buttons)};
  }, [raw]);
}

export function useEditButtons(): EditButtonSettings {
  return useEditButtonPreferences().settings;
}
