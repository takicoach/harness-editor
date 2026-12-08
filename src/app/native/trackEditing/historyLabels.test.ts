import { describe, expect, it } from 'vitest';
import { SequenceSession, type EditRequest } from '../../../core/sequence/session';
import { editRequest } from '../../../server/sequence/editRequest';
import { planClipGain } from '../volumeLine';
import { planAttributePaste, planAttributeRemoval } from './attributePaste';
import { labDocument, withMusic } from './__fixtures__/lab';
import { SEQUENCE_COMMAND_TYPES } from '../../../core/sequence/commandTypes';
import { HISTORY_FALLBACK_LABEL, historyLabel, historyRows, jumpHistory, knownHistoryKinds, nextUndoLabel } from './historyLabels';

describe('historyLabel', () => {
  it('has a Japanese name for the commands a person can issue', () => {
    const quiet = new Set(['batch', 'undo', 'redo', 'trim', 'update-archived-clip', 'rebase-native-insert-own-keyframe-clock', 'rebase-native-insert-own-source',
      'upgrade-native-speed-operations', 'upgrade-native-speed', 'register-native-speed', 'register-native-insert-own-speed']);
    const missing = SEQUENCE_COMMAND_TYPES.filter(type => !quiet.has(type) && !knownHistoryKinds().includes(type));
    expect(missing).toEqual([]);
  });
  it('names the version-history restore step', () => {
    expect(historyLabel('restore-version')).toBe('以前の版に戻す');
  });
  it('falls back for unknown kinds', () => {
    expect(historyLabel('something-new')).toBe(HISTORY_FALLBACK_LABEL);
    expect(historyLabel(undefined)).toBe(HISTORY_FALLBACK_LABEL);
  });
  it('names a batch by its main kind and skips support kinds', () => {
    expect(historyLabel('batch:set-sequence-format,register-assets,insert')).toBe('素材を配置');
    expect(historyLabel('batch:set-main-tracks')).toBe('並びの記録');
    expect(historyLabel('batch')).toBe(HISTORY_FALLBACK_LABEL);
    // 補助の種類がいくつ並んでも、補助でない最初の種類が名前になる
    expect(historyLabel('batch:set-sequence-format,register-assets,set-main-tracks,update-archived-clip,insert')).toBe('素材を配置');
  });
});
it('names gain edits, gain-only paste, and resets separately across undo and redo',()=>{
  const doc=withMusic(labDocument());
  const audio=doc.clips.find(clip=>clip.id==='a-a')!;
  if(audio.content.kind!=='audio')throw new Error('音声が必要です');
  audio.content.volumeCurve=[{at:4,level:.5}];
  const session=new SequenceSession('test',doc), unlocked=new Set<string>();
  const run=(command:EditRequest['command'])=>{
    const request=editRequest({sessionId:'test',expectedRevision:session.revision,executionId:`op-${session.revision}`,command});
    session.execute(request);
  };
  const currentAudio=()=>session.document.clips.find(clip=>clip.id===audio.id)!.content;
  run(planClipGain([audio],6,true,unlocked)!);
  expect(currentAudio()).toMatchObject({settings:{gainDb:6},volumeCurve:[{at:4,level:.5}]});
  const music=doc.clips.find(clip=>clip.id==='music')!;
  run(planAttributePaste(session.document,[music],[audio.id],['gain'],unlocked));
  expect(currentAudio()).toMatchObject({settings:{gainDb:-12}});
  const reset=planAttributeRemoval(session.document,[audio.id],['gain'],unlocked)!;
  run({type:'batch',commands:[{type:'batch',commands:[reset]}]});
  expect(currentAudio()).toMatchObject({settings:{gainDb:0}});
  expect(currentAudio()).not.toHaveProperty('volumeCurve');
  expect(historyRows(session.history).slice(1).map(row=>row.label)).toEqual(['クリップのゲインを調整','属性を貼り付け','属性を初期化']);
  run({type:'undo'});
  expect(historyRows(session.history).at(-1)).toMatchObject({label:'属性を初期化',state:'future'});
  run({type:'redo'});
  expect(historyRows(session.history).at(-1)).toMatchObject({label:'属性を初期化',state:'current'});
});
describe('historyRows', () => {
  it('marks past, current and future around the cursor', () => {
    const rows = historyRows({ entries: ['split', 'delete', 'move'], cursor: 2 });
    expect(rows.map(row => [row.label, row.state])).toEqual([['最初の状態', 'past'], ['クリップを分割', 'past'], ['クリップを削除', 'current'], ['クリップを移動', 'future']]);
  });
  it('shows only the initial row when nothing happened or the server sent no history', () => {
    expect(historyRows(undefined)).toEqual([{ index: 0, label: '最初の状態', state: 'current' }]);
  });
});
describe('jumpHistory', () => {
  /** 本物の履歴のように、送るたびに cursor が動く偽のセッション。 */
  const fake = (start: number, sessionId = 's') => {
    const state = { sessionId, cursor: start }, sent: string[] = [];
    const run = async (command: { type: 'undo' | 'redo' }) => { sent.push(command.type); state.cursor += command.type === 'undo' ? -1 : 1; return true; };
    return { state, sent, run, read: () => ({ sessionId: state.sessionId, cursor: state.cursor }) };
  };
  it('sends undo/redo the needed number of times, one at a time', async () => {
    const a = fake(3);
    expect(await jumpHistory(a.run, a.read, 1)).toBe(2);
    expect(a.sent).toEqual(['undo', 'undo']);
    const b = fake(0);
    expect(await jumpHistory(b.run, b.read, 2)).toBe(2);
    expect(b.sent).toEqual(['redo', 'redo']);
  });
  it('does nothing for the current row or when there is no state', async () => {
    const a = fake(2);
    expect(await jumpHistory(a.run, a.read, 2)).toBe(0);
    expect(await jumpHistory(a.run, () => null, 0)).toBe(0);
    expect(a.sent).toEqual([]);
  });
  it('stops at the first failure', async () => {
    const a = fake(3); let calls = 0;
    const run = async (c: { type: 'undo' | 'redo' }) => ++calls < 2 ? a.run(c) : false;
    expect(await jumpHistory(run, a.read, 0)).toBe(1);
  });
  it('stops when someone else moved the history in between (the cursor is not where we left it)', async () => {
    const a = fake(4);
    const run = async (c: { type: 'undo' | 'redo' }) => { const ok = await a.run(c); if (a.sent.length === 1) a.state.cursor -= 1; return ok; };
    expect(await jumpHistory(run, a.read, 0)).toBe(1);
    expect(a.sent).toEqual(['undo']);
  });
  it('does not send when the session was replaced', async () => {
    const a = fake(3);
    const run = async (c: { type: 'undo' | 'redo' }) => { const ok = await a.run(c); a.state.sessionId = 'other'; return ok; };
    expect(await jumpHistory(run, a.read, 0)).toBe(1);
    expect(a.sent).toEqual(['undo']);
  });
  it('ignores a second jump while one is running', async () => {
    const a = fake(3), guard = { current: false };
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const slow = async (c: { type: 'undo' | 'redo' }) => { await gate; return a.run(c); };
    const first = jumpHistory(slow, a.read, 2, guard);
    expect(await jumpHistory(a.run, a.read, 0, guard)).toBe(0);
    release(); expect(await first).toBe(1);
    expect(guard.current).toBe(false);
    expect(a.sent).toEqual(['undo']);
  });
});

it('次に元に戻す操作の名前は、適用済みの最後の操作（無ければ無し）', () => {
  expect(nextUndoLabel(undefined)).toBeUndefined();
  expect(nextUndoLabel({ entries: ['add-edit-note'], cursor: 0 })).toBeUndefined();
  expect(nextUndoLabel({ entries: ['add-edit-note', 'remove-edit-note'], cursor: 1 })).toBe('マーカーを追加');
  expect(nextUndoLabel({ entries: ['unknown-kind'], cursor: 1 })).toBe('編集');
});
