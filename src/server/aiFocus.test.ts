import { describe, expect, it } from 'vitest';
import type { AiScreen } from '../shared/aiFocus';
import { AiFocusRegistry } from './aiFocus';

const screen = (projectId: string, mode: AiScreen['mode'] = 'video'): AiScreen => ({ projectId, projectName: `名前-${projectId}`, mode,
  target: mode === 'video' ? { kind: 'video', editorSessionId: `w-${projectId}` } : null, playheadSec: null, selection: [], materials: '' });
function clock() { let now = 1000; return { now: () => now, advance: (ms: number) => { now += ms; } }; }

describe('主画面の台帳', () => {
  it('AI タブを開いた画面（claim）が主画面になり、別の画面が開けば移る。定期報告（beat）では移らない', () => {
    const time = clock(), registry = new AiFocusRegistry(time.now, 15000);
    registry.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    expect(registry.beat({ pageId: 'page-bbbb', seq: 1, screen: screen('b') })).toEqual({ primary: false });
    expect(registry.primary()).toMatchObject({ pageId: 'page-aaaa', screen: { projectId: 'a' } });
    registry.claim({ pageId: 'page-bbbb', seq: 2, screen: screen('b', 'slides') });
    expect(registry.primary()).toMatchObject({ pageId: 'page-bbbb', screen: { projectId: 'b', mode: 'slides' } });
  });
  it('古い連番の報告は捨てる（StrictMode の二重実行で順序が入れ替わっても戻らない）', () => {
    const registry = new AiFocusRegistry(clock().now, 15000);
    registry.claim({ pageId: 'page-aaaa', seq: 5, screen: screen('b') });
    registry.beat({ pageId: 'page-aaaa', seq: 4, screen: null });
    expect(registry.primary()?.screen?.projectId).toBe('b');
    registry.beat({ pageId: 'page-aaaa', seq: 6, screen: screen('c', 'thumbnail') });
    expect(registry.primary()?.screen).toMatchObject({ projectId: 'c', mode: 'thumbnail' });
  });
  it('閉じた画面（release）と、15 秒報告の無い画面は主画面でなくなる', () => {
    const time = clock(), registry = new AiFocusRegistry(time.now, 15000);
    registry.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    registry.release('page-aaaa');
    expect(registry.primary()).toBeNull();
    registry.claim({ pageId: 'page-bbbb', seq: 1, screen: screen('b') });
    time.advance(14999);
    expect(registry.primary()?.pageId).toBe('page-bbbb');
    time.advance(1);
    expect(registry.primary()).toBeNull();
  });
  it('送信（Enter）の時の主画面の状況を「最後の依頼」（画面の表示用）として残す。主画面が無ければ無い', () => {
    const time = clock(), registry = new AiFocusRegistry(time.now, 15000);
    expect(registry.noteSubmit()).toBeNull();
    registry.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a') });
    expect(registry.noteSubmit()).toEqual({ projectId: 'a', projectName: '名前-a', mode: 'video', at: 1000 });
    registry.beat({ pageId: 'page-aaaa', seq: 2, screen: screen('b') });
    expect(registry.request()?.projectId).toBe('a');
    registry.beat({ pageId: 'page-aaaa', seq: 3, screen: null });
    expect(registry.noteSubmit()).toBeNull();
  });
  it('書き込みの照合はしない（依頼の台帳 aiRequests.ts へ移した。ここに残すのは画面の表示用の「最後の依頼」だけ）', () => {
    expect('checkWriteTarget' in new AiFocusRegistry(clock().now, 15000)).toBe(false);
  });
  it('AI が最後に確認した状況（harness-editor context を呼んだ時の主画面）を覚える', () => {
    const time = clock(), registry = new AiFocusRegistry(time.now, 15000);
    registry.claim({ pageId: 'page-aaaa', seq: 1, screen: screen('a', 'slides') });
    time.advance(500);
    registry.noteContextRead();
    expect(registry.view()).toMatchObject({ primary: { pageId: 'page-aaaa' }, request: null,
      lastRead: { projectId: 'a', projectName: '名前-a', mode: 'slides', at: 1500 } });
  });
  it('形の違う報告は例外にする（口で 400 にする）', () => {
    const registry = new AiFocusRegistry(clock().now, 15000);
    expect(() => registry.beat({ pageId: 'page-aaaa', seq: 1, screen: { projectId: 'a' } })).toThrow();
  });
});
