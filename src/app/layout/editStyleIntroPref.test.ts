/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editStyleIntroShown, markEditStyleIntroShown } from './editStyleIntroPref';

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe('編集タブの配置の案内の記録', () => {
  it('未記録なら出す。記録すると {"v":1,"shown":true} が残り、以後は出さない', () => {
    expect(editStyleIntroShown()).toBe(false);
    markEditStyleIntroShown();
    expect(localStorage.getItem('sme-edit-style-intro-v1')).toBe('{"v":1,"shown":true}');
    expect(editStyleIntroShown()).toBe(true);
  });
  it('localStorage が使えない時は出した扱い（毎回出さない）で、書き込みの失敗も投げない', () => {
    const fail = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
    expect(editStyleIntroShown()).toBe(true);
    expect(() => markEditStyleIntroShown()).not.toThrow();
  });
  it('既存の保存キーと配置の保存には触らない', () => {
    localStorage.setItem('sme-editor-prefs', 'keep-prefs'); localStorage.setItem('sme-panel-layout-edit', 'tall-dock'); localStorage.setItem('sme-keymap-v1', 'keep-keymap'); localStorage.setItem('sme-edit-style-v1', '{"v":1,"style":"track"}');
    markEditStyleIntroShown();
    expect(localStorage.getItem('sme-editor-prefs')).toBe('keep-prefs');
    expect(localStorage.getItem('sme-panel-layout-edit')).toBe('tall-dock');
    expect(localStorage.getItem('sme-keymap-v1')).toBe('keep-keymap');
    expect(localStorage.getItem('sme-edit-style-v1')).toBe('{"v":1,"style":"track"}');
  });
});
