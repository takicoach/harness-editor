/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWorkspaceLayout } from './editLayout';

afterEach(() => vi.restoreAllMocks());
const chosen = { edit: 'tall-dock', finish: 'standard' } as const;

describe('画面に出す配置', () => {
  it('編集タブは常にトラック配置で、編集タブの既存の配置選択は読まない（2026-11-29 段 5）', () => {
    for (const style of ['track', 'track-only'] as const) {
      expect(resolveWorkspaceLayout('edit', style, chosen)).toBe('track');
      expect(resolveWorkspaceLayout('edit', style, { edit: 'standard', finish: 'tall-dock' })).toBe('track');
    }
  });
  it('仕上げタブは既存の選択（Harness の並び）、確認タブは常に standard', () => {
    for (const style of ['track', 'track-only'] as const) {
      expect(resolveWorkspaceLayout('finish', style, chosen)).toBe('standard');
      expect(resolveWorkspaceLayout('finish', style, { edit: 'standard', finish: 'tall-dock' })).toBe('tall-dock');
      expect(resolveWorkspaceLayout('review', style, { edit: 'standard', finish: 'tall-dock' })).toBe('standard');
    }
  });
  it('保存領域を読み書きしない', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem'), set = vi.spyOn(Storage.prototype, 'setItem');
    resolveWorkspaceLayout('edit', 'track', chosen); resolveWorkspaceLayout('finish', 'track', chosen);
    expect(get).not.toHaveBeenCalled(); expect(set).not.toHaveBeenCalled();
  });
});
