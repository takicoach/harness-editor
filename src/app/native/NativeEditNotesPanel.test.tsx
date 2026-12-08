// src/app/native/NativeEditNotesPanel.test.tsx
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applySequenceCommand } from '../../core/sequence/commands';
import { fixture } from '../../core/sequence/fixtures';
import type { SequenceDocument } from '../../core/sequence/model';
import { CUT_PLAYHEAD_REASON, planDraftCommit, type DraftCommitResult } from './editNotesView';
import { NativeEditNotesPanel, type NativeEditNotesPanelProps } from './NativeEditNotesPanel';
import { NOTES_PAID_OFFER_TEXT } from '../../shared/paidOffer';

const AT = '2026-10-16T01:02:03.000Z';
function notes(): SequenceDocument {
  let value = fixture(); value.main = { videoTrackId: 'v1' };
  for (const frame of [120, 30, 60]) value = applySequenceCommand(value, { type: 'add-edit-note', text: `指示 ${frame}`, frame, at: AT });
  return value;
}
const patch = (value: SequenceDocument, frame: number, fields: object): SequenceDocument =>
  ({ ...value, editNotes: value.editNotes!.map(note => note.frame === frame ? { ...note, ...fields } : note) });
const idAt = (value: SequenceDocument, frame: number) => value.editNotes!.find(note => note.frame === frame)!.id;
afterEach(cleanup);
function setup(extra: Partial<NativeEditNotesPanelProps> = {}) {
  const props: NativeEditNotesPanelProps = { projectId: 'p1', document: notes(), insert: { ok: true, frame: 45 }, draft: null,
    onOpenDraft: vi.fn(async () => ({ key: 1, frame: 45 })), onCloseDraft: vi.fn(), selectedId: null, onPick: vi.fn(),
    onAdd: vi.fn(async () => true), onUpdate: vi.fn(async () => true), onRemove: vi.fn(async () => true), onStatus: vi.fn(async () => true),
    request: null, onRequest: vi.fn(), onCancelRequest: vi.fn(), busy: false, voiceEnabled: false, onVoiceError: vi.fn(), ...extra };
  return { props, view: render(<NativeEditNotesPanel {...props} />) };
}
const rows = (view: ReturnType<typeof render>) => within(view.getByRole('list', { name: '指示の一覧' })).getAllByRole('listitem');

describe('指示タブ', () => {
  it('書いている文をタイムラインへ渡す（入力欄が閉じれば空）', () => {
    const onDraftText = vi.fn(), { props, view } = setup({ draft: { key: 1, frame: 45 }, onDraftText });
    fireEvent.change(view.getByRole('textbox', { name: /指示（/ }), { target: { value: 'BGM を下げて' } });
    expect(onDraftText).toHaveBeenLastCalledWith('BGM を下げて');
    view.rerender(<NativeEditNotesPanel {...props} draft={null} />);
    expect(onDraftText).toHaveBeenLastCalledWith('');
  });
  it('入力欄の時刻の前に仮の点と同じ番号のバッジを出し、後ろの指示の番号を繰り下げる', () => {
    const { view } = setup({ draft: { key: 1, frame: 45 } });
    expect(view.container.querySelector('.native-edit-notes-draft .native-edit-note-number')!.textContent).toBe('2');
    expect(rows(view).map(row => row.querySelector('.native-edit-note-number')!.textContent)).toEqual(['1', '3', '4']);
  });
  it('入力欄が無ければバッジも無く、番号は今のまま', () => {
    const { view } = setup();
    expect(view.container.querySelector('.native-edit-notes-draft')).toBeNull();
    expect(rows(view).map(row => row.querySelector('.native-edit-note-number')!.textContent)).toEqual(['1', '2', '3']);
  });
  it('一覧は時刻順に番号を振り、押すとその指示へ移動する', () => {
    const { view, props } = setup();
    expect(rows(view).map(row => [row.querySelector('.native-edit-note-number')!.textContent, row.querySelector('.native-edit-note-time')!.textContent,
      row.querySelector('.native-edit-note-text')!.textContent])).toEqual([['1', '0:01', '指示 30'], ['2', '0:02', '指示 60'], ['3', '0:04', '指示 120']]);
    fireEvent.click(within(rows(view)[1]!).getByRole('button', { name: /^2/ }));
    expect(props.onPick).toHaveBeenCalledWith(idAt(props.document, 60));
  });
  it('「● いま止めた位置に指示（N）」で入力欄を開く。Enter で追加、変換中の Enter では追加しない', async () => {
    const { view, props } = setup({ draft: { key: 1, frame: 45 } });
    fireEvent.click(view.getByRole('button', { name: '● いま止めた位置に指示（N）' }));
    expect(props.onOpenDraft).toHaveBeenCalled();
    const input = view.getByRole('textbox', { name: '指示（0:01）' });
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: '色を明るく' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(props.onAdd).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onAdd).toHaveBeenCalledWith(45, '色を明るく');
    await vi.waitFor(() => expect(props.onCloseDraft).toHaveBeenCalled());
  });
  it('Esc で取りやめ、追加に失敗したら書いた文を残す', async () => {
    const { view, props } = setup({ draft: { key: 1, frame: 45 }, onAdd: vi.fn(async () => false) });
    const input = view.getByRole('textbox', { name: '指示（0:01）' });
    fireEvent.change(input, { target: { value: '残す文' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await vi.waitFor(() => expect(props.onAdd).toHaveBeenCalled());
    expect(props.onCloseDraft).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('残す文');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(props.onCloseDraft).toHaveBeenCalled();
  });
  it('書き直し（Enter）・削除・済・未対応に戻す', () => {
    const value = patch(notes(), 30, { status: 'ai-done', aiRequestId: 'enr-1', aiSummary: '明るくしました' });
    const { view, props } = setup({ document: value });
    const first = within(rows(view)[0]!);
    fireEvent.click(first.getByRole('button', { name: '済' }));
    expect(props.onStatus).toHaveBeenCalledWith(idAt(value, 30), 'confirmed');
    fireEvent.click(first.getByRole('button', { name: '未対応に戻す' }));
    expect(props.onStatus).toHaveBeenCalledWith(idAt(value, 30), 'open');
    fireEvent.click(first.getByRole('button', { name: '削除' }));
    expect(props.onRemove).toHaveBeenCalledWith(idAt(value, 30));
    fireEvent.click(first.getByRole('button', { name: '書き直す' }));
    const edit = first.getByRole('textbox', { name: '指示 1 の書き直し' });
    fireEvent.change(edit, { target: { value: 'もっと明るく' } });
    fireEvent.keyDown(edit, { key: 'Enter' });
    expect(props.onUpdate).toHaveBeenCalledWith(idAt(value, 30), 'もっと明るく');
  });
  it('依頼ボタン: 未対応の数を出して押すと依頼し、依頼中があれば押せず「前の依頼を取り消す」で取り消す', () => {
    const open = setup();
    fireEvent.click(open.view.getByRole('button', { name: '✦ AI にまとめて依頼（未対応 3 件）' }));
    expect(open.props.onRequest).toHaveBeenCalled();
    cleanup();
    const { view, props } = setup({ document: patch(notes(), 30, { status: 'requested', aiRequestId: 'enr-1' }) });
    expect((view.getByRole('button', { name: '依頼中（1 件）' }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByRole('status').textContent).toBe('依頼が止まっています。AI タブで続きを頼むか、取り消してください');
    fireEvent.click(view.getByRole('button', { name: '前の依頼を取り消す' }));
    expect(props.onCancelRequest).toHaveBeenCalledWith('enr-1');
  });
  it('依頼ボタンは欄のいちばん上にあり、「いま止めた位置に指示」と一覧より前に来る（指示が増えても送らずに押せる）', () => {
    const { view } = setup();
    // 外枠（.native-edit-notes-frame）の中の一覧の送り（.native-edit-notes）の先頭が上の操作欄
    const panel = view.container.querySelector('.native-edit-notes-frame>.native-edit-notes')!;
    expect(panel.firstElementChild!.classList.contains('native-edit-notes-dock')).toBe(true);
    expect(panel.firstElementChild!.firstElementChild!.getAttribute('aria-label')).toBe('AI への依頼');
    const send = view.getByRole('button', { name: '✦ AI にまとめて依頼（未対応 3 件）' });
    const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(send, view.getByRole('button', { name: '● いま止めた位置に指示（N）' }))).toBe(true);
    expect(follows(send, view.getByRole('list', { name: '指示の一覧' }))).toBe(true);
  });
  it('依頼の状態の文言は応答のとおりに出す', () => {
    const { view } = setup({ document: patch(notes(), 30, { status: 'requested', aiRequestId: 'enr-1' }),
      request: { id: 'enr-1', projectId: 'p1', state: 'queued', action: 'queued', reason: 'working', message: 'AI の作業が終わり次第、自動で依頼します', noteIds: [], remaining: 1 } });
    expect(view.getByRole('status').textContent).toBe('AI の作業が終わり次第、自動で依頼します');
  });
  it('最初の応答が来るまでは「依頼が止まっています」を出さない', () => {
    const { view } = setup({ document: patch(notes(), 30, { status: 'requested', aiRequestId: 'enr-1' }), loading: true });
    expect(view.queryByRole('status')).toBeNull();
  });
  it('完了（done）の文言を出し、「未対応に戻した」指示に「依頼の後に変更あり」を付けない', () => {
    const value = patch(notes(), 30, { status: 'open', aiRequestId: 'enr-1' });
    const { view } = setup({ document: value, request: { id: 'enr-1', projectId: 'p1', state: 'done', action: 'submitted', reason: null, message: '依頼した指示はすべて返ってきました', noteIds: [], remaining: 0 } });
    expect(view.getByRole('status').textContent).toBe('依頼した指示はすべて返ってきました');
    expect(rows(view)[0]!.textContent).not.toContain('依頼の後に変更あり');
  });
  it('カットした部分では足せない（理由を出し、押せない）', () => {
    const { view } = setup({ insert: { ok: false, reason: CUT_PLAYHEAD_REASON } });
    expect((view.getByRole('button', { name: '● いま止めた位置に指示（N）' }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.getByText(CUT_PLAYHEAD_REASON)).toBeTruthy();
  });
  it('状態の表示: AI 対応済み・位置が特定できない・依頼の後に変更あり', () => {
    let value = patch(notes(), 30, { status: 'ai-done', aiRequestId: 'enr-1', aiSummary: '明るくしました' });
    value = patch(value, 60, { resolution: 'lost' });
    value = patch(value, 120, { aiRequestId: 'enr-2' });
    const { view } = setup({ document: value, request: { id: 'enr-2', projectId: 'p1', state: 'sent', action: 'submitted', reason: 'idle', message: 'AI に依頼しました。AI が直し始めます', noteIds: [], remaining: 0 } });
    const [first, second, third] = rows(view);
    expect(first!.textContent).toContain('AI 対応済み・要確認');
    expect(first!.textContent).toContain('AI: 明るくしました');
    expect(second!.dataset.unplaced).toBe('true');
    expect(second!.textContent).toContain('位置が特定できません');
    expect(third!.textContent).toContain('依頼の後に変更あり');
  });
});

describe('次の入力欄へ進む前の確定', () => {
  function withCommit(extra: Partial<NativeEditNotesPanelProps> = {}) {
    let commit: (() => Promise<DraftCommitResult>) | null = null;
    const registerCommit = vi.fn((fn: (() => Promise<DraftCommitResult>) | null) => { commit = fn; });
    const made = setup({ draft: { key: 1, frame: 45 }, registerCommit, ...extra });
    const input = made.view.getByRole('textbox', { name: '指示（0:01）' }) as HTMLInputElement;
    return { ...made, input, run: () => commit!() };
  }
  it('文があれば前の位置で確定する（Enter と同じ onAdd）', async () => {
    const { props, input, run } = withCommit();
    fireEvent.change(input, { target: { value: '  前の文  ' } });
    expect(await run()).toBe('committed');
    expect(props.onAdd).toHaveBeenCalledWith(45, '前の文');
  });
  it('空白だけなら何も足さずに移る', async () => {
    const { props, input, run } = withCommit();
    fireEvent.change(input, { target: { value: '   ' } });
    expect(await run()).toBe('moved');
    expect(props.onAdd).not.toHaveBeenCalled();
  });
  it('断られたら failed を返し、書いた文を残す', async () => {
    const { input, run } = withCommit({ onAdd: vi.fn(async () => false) });
    fireEvent.change(input, { target: { value: '残す' } });
    expect(await run()).toBe('failed');
    expect(input.value).toBe('残す');
  });
  it('変換中は確定せず待つ。変換が終われば確定する', async () => {
    const { props, input, run } = withCommit();
    fireEvent.change(input, { target: { value: 'にほ' } });
    fireEvent.compositionStart(input);
    expect(await run()).toBe('wait');
    expect(props.onAdd).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    expect(await run()).toBe('committed');
  });
  it('入力欄が無ければ moved', async () => {
    let commit: (() => Promise<DraftCommitResult>) | null = null;
    setup({ registerCommit: fn => { commit = fn; } });
    expect(await commit!()).toBe('moved');
  });
  it('planDraftCommit: 欄なし・空・変換中・確定', () => {
    expect(planDraftCommit(null, 'x', false)).toEqual({ kind: 'move' });
    expect(planDraftCommit({ key: 1, frame: 9 }, ' ', false)).toEqual({ kind: 'move' });
    expect(planDraftCommit({ key: 1, frame: 9 }, 'a', true)).toEqual({ kind: 'wait' });
    expect(planDraftCommit({ key: 1, frame: 9 }, ' a ', false)).toEqual({ kind: 'commit', frame: 9, text: 'a' });
  });
});


describe('上の欄の Dock', () => {
  const dockOf = (view: ReturnType<typeof render>) => view.container.querySelector<HTMLElement>('.native-edit-notes-dock')!;
  const scrollTo = (view: ReturnType<typeof render>, top: number) => {
    const list = view.container.querySelector<HTMLElement>('.native-edit-notes')!;
    Object.defineProperty(list, 'scrollTop', { configurable: true, value: top });
    fireEvent.scroll(list);
  };
  it('依頼と「指示を足す」は上の欄にあり、一覧はその外', () => {
    const { view } = setup();
    const dock = dockOf(view);
    expect(within(dock).getByRole('button', { name: '✦ AI にまとめて依頼（未対応 3 件）' })).toBeTruthy();
    expect(within(dock).getByRole('button', { name: '● いま止めた位置に指示（N）' })).toBeTruthy();
    expect(dock.contains(view.getByRole('list', { name: '指示の一覧' }))).toBe(false);
  });
  it('一覧を下へ送ると隠れ、上へ戻すと出る', () => {
    const { view } = setup();
    expect(dockOf(view).dataset.dock).toBe('shown');
    scrollTo(view, 60);
    expect(dockOf(view).dataset.dock).toBe('hidden');
    scrollTo(view, 40);
    expect(dockOf(view).dataset.dock).toBe('shown');
  });
  it('隠れている時に上端へマウスを寄せると出て、欄から離れるとまた隠れる', () => {
    const { view } = setup();
    scrollTo(view, 60);
    fireEvent.mouseMove(view.container.querySelector('.native-edit-notes')!, { clientY: 40 });
    expect(dockOf(view).dataset.dock).toBe('hidden');
    fireEvent.mouseMove(view.container.querySelector('.native-edit-notes')!, { clientY: 10 });
    expect(dockOf(view).dataset.dock).toBe('shown');
    fireEvent.mouseLeave(dockOf(view));
    expect(dockOf(view).dataset.dock).toBe('hidden');
  });
  it('欄の中へフォーカスが入ると出る（キーボードでも届く）', () => {
    const { view } = setup();
    scrollTo(view, 60);
    fireEvent.focus(view.getByRole('button', { name: '● いま止めた位置に指示（N）' }));
    expect(dockOf(view).dataset.dock).toBe('shown');
  });
  it('入力欄を開くと出て、開いている間は送っても隠さない（閉じた時は開いた後の送りに従う）', () => {
    const { view, props } = setup();
    scrollTo(view, 60);
    view.rerender(<NativeEditNotesPanel {...props} draft={{ key: 1, frame: 45 }} />);
    expect(dockOf(view).dataset.dock).toBe('shown');
    view.rerender(<NativeEditNotesPanel {...props} draft={null} />);
    expect(dockOf(view).dataset.dock).toBe('shown');
    view.rerender(<NativeEditNotesPanel {...props} draft={{ key: 2, frame: 45 }} />);
    scrollTo(view, 120);
    expect(dockOf(view).dataset.dock).toBe('shown');
    view.rerender(<NativeEditNotesPanel {...props} draft={null} />);
    expect(dockOf(view).dataset.dock).toBe('hidden');
  });
});

describe('指示の欄の有料版の案内（0.9.0）', () => {
  const offer = (view: ReturnType<typeof render>) => view.queryByRole('note');
  it('見えている欄で案内を 1 回だけ取り、取れた時だけ下端に閉じられる 1 行を出す', () => {
    const claimOffer = vi.fn(() => true), { props, view } = setup({ claimOffer, active: true });
    expect(claimOffer).toHaveBeenCalledOnce();
    const note = within(offer(view)!);
    expect(note.getByText(NOTES_PAID_OFFER_TEXT)).toBeTruthy();
    // 一覧の送りの外に置く（送りの中だと、長い一覧で見えないまま枠を使う・低い欄で上の操作欄と重なる）。高さは欄の中で別に取る。
    const band = offer(view)!;
    expect(band.classList.contains('native-edit-notes-offer')).toBe(true);
    expect(band.closest('.native-edit-notes')).toBeNull();
    expect(band.parentElement!.classList.contains('native-edit-notes-frame')).toBe(true);
    expect(band.parentElement!.querySelector(':scope>.native-edit-notes')).not.toBeNull();
    expect(note.getByRole('link', { name: 'くわしく見る' }).getAttribute('href')).toBe('https://video-harness.app/plugin/');
    view.rerender(<NativeEditNotesPanel {...props} document={patch(props.document, 30, { text: '直した' })} />);
    expect(claimOffer).toHaveBeenCalledOnce();
    fireEvent.click(note.getByRole('button', { name: '有料プラグインの案内を閉じる' }));
    expect(offer(view)).toBeNull();
    view.rerender(<NativeEditNotesPanel {...props} active={false} />);
    view.rerender(<NativeEditNotesPanel {...props} active />);
    expect(claimOffer).toHaveBeenCalledOnce();
    expect(offer(view)).toBeNull();
  });
  it('取れなければ（有料版・起動中に出した後・チュートリアル中）出さず、判定待ちが明けて取れた時に出す', () => {
    const claimOffer = vi.fn(() => false), { props, view } = setup({ claimOffer, active: true });
    expect(claimOffer).toHaveBeenCalledOnce();
    expect(offer(view)).toBeNull();
    const later = vi.fn(() => true);
    view.rerender(<NativeEditNotesPanel {...props} claimOffer={later} />);
    expect(later).toHaveBeenCalledOnce();
    expect(offer(view)).not.toBeNull();
  });
  it('隠れている欄では取らず、見えた時に取る', () => {
    const claimOffer = vi.fn(() => true), { props, view } = setup({ claimOffer, active: false });
    expect(claimOffer).not.toHaveBeenCalled();
    expect(offer(view)).toBeNull();
    view.rerender(<NativeEditNotesPanel {...props} active />);
    expect(claimOffer).toHaveBeenCalledOnce();
    expect(offer(view)).not.toBeNull();
  });
  it('口が無ければ（部品だけで使う時）何も出さない', () => {
    const { view } = setup({ active: true });
    expect(offer(view)).toBeNull();
  });
});
