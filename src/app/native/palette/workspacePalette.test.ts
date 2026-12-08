/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SequenceAsset } from '../../../core/sequence/model';
import { HARNESS_PRESET } from '../keymap/presets';
import { releases, resolveKeymap } from '../keymap/resolve';
import { shuttleBlur, shuttleCommand, stopCodeReleased, type ShuttleKeyState } from '../shuttleKeys';
import { workspacePaletteItems } from './workspacePalette';

const keymap = resolveKeymap(HARNESS_PRESET, {}, 'edit');
const asset = (id: string, kind: SequenceAsset['kind']) => ({ id, kind, name: `素材 ${id}` }) as unknown as SequenceAsset;
const listeners: Array<[string, EventListener]> = [];
const listen = (type: string, listener: EventListener) => { window.addEventListener(type, listener); listeners.push([type, listener]); };
afterEach(() => { for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener); });

function build(over: Partial<Parameters<typeof workspacePaletteItems>[0]> = {}) {
  const revealAsset = vi.fn(), openSettingsRow = vi.fn();
  const items = workspacePaletteItems({ keymap, thumbnailOpen: false, assets: [asset('a1', 'media'), asset('c1', 'component')], revealAsset, openSettingsRow, ...over });
  return { items, revealAsset, openSettingsRow };
}

describe('作業画面の検索窓の結果', () => {
  it('素材の結果は素材一覧での表示（revealAsset: タブ・絞り込みの解除・フォルダを開く）へつなぎ、一覧に行の無い部品の素材は出さない', () => {
    const { items, revealAsset } = build();
    const assets = items.filter(item => item.group === 'assets');
    expect(assets.map(item => item.id)).toEqual(['a1']);
    assets[0]!.run();
    expect(revealAsset).toHaveBeenCalledWith('a1');
  });

  it('「停止」を実行しても押したままの状態を残さない（次の J・L が 1 コマ送りにならない）', () => {
    const state: ShuttleKeyState = { kHeld: false };
    listen('keydown', event => { const e = event as KeyboardEvent; if (e.key === 'k') shuttleCommand('stop', false, e, state, null); });
    listen('keyup', event => { const e = event as KeyboardEvent; if (stopCodeReleased(e, state) || releases(e, keymap, 'shuttle-stop')) shuttleBlur(state); });
    const stop = build().items.find(item => item.id === 'shuttle-stop')!;
    stop.run();
    expect(state.kHeld).toBe(false);
  });

  it('サムネの作業画面では動画の操作（キーが届かない物）を出さず、設定の項目は出す', () => {
    const { items } = build({ thumbnailOpen: true });
    expect(items.some(item => item.group === 'actions')).toBe(false);
    expect(items.some(item => item.group === 'assets')).toBe(false);
    expect(items.some(item => item.group === 'settings')).toBe(true);
  });
});
