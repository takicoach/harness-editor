import { describe, expect, it } from 'vitest';
import { AiRequestLedger } from './aiRequests';
import { aiWorkList } from './aiWork';
import type { InstructionRecord } from '../shared/types';

const make = () => {
  let now = 1_000;
  const ledger = new AiRequestLedger(() => now);
  ledger.startGeneration('gen-1');
  return { ledger, tick: (ms: number) => { now += ms; }, now: () => now };
};
const A = { projectId: 'a', projectName: '講義 A', mode: 'video' as const };
const B = { projectId: 'b', projectName: '講義 B', mode: 'slides' as const };
const record = (id: string, projectId: string, text: string, reply: string | null = null) =>
  ({ id, projectId, projectDir: `/p/${projectId}`, text, context: {}, status: 'processing', reply, createdAt: 1, updatedAt: 1 }) as unknown as InstructionRecord;

describe('作業の一覧（aiWorkList）', () => {
  it('開いている依頼は作業中。ボタンの依頼は頼んだ文を、端末の依頼はモードで「していること」にする', () => {
    const { ledger } = make();
    ledger.create({ ...A, id: 'inst-1', source: 'button' });
    ledger.create({ ...B, source: 'terminal', handed: true });
    const list = aiWorkList({ requests: ledger.list(), recordOf: id => (id === 'inst-1' ? record('inst-1', 'a', '冒頭の無音を詰めて\n2 行目') : undefined), phase: 'working', tool: 'claude' });
    expect(list.tool).toBe('claude');
    expect(list.items.map(item => [item.projectId, item.state, item.detail])).toEqual([
      ['b', 'working', 'スライドの依頼を進めています'],
      ['a', 'working', '冒頭の無音を詰めて'],
    ]);
  });
  it('AI が確認を待っている間・書き込みを止めた依頼は確認待ち', () => {
    const { ledger } = make();
    const a = ledger.create({ ...A, source: 'terminal' });
    expect(aiWorkList({ requests: ledger.list(), recordOf: () => undefined, phase: 'permission', tool: 'claude' }).items[0])
      .toMatchObject({ state: 'review', detail: 'AI が確認を待っています' });
    ledger.checkWrite(a.id, 'b');
    expect(aiWorkList({ requests: ledger.list(), recordOf: () => undefined, phase: 'working', tool: 'claude' }).items[0])
      .toMatchObject({ state: 'review', detail: '別の案件（b）への書き込みを止めました' });
  });
  it('終わった依頼は終わった（AI の一言があればそれ）。案件ごとに一番新しい依頼 1 件だけ。作業中が優先', () => {
    const { ledger, tick } = make();
    ledger.create({ ...A, id: 'inst-1', source: 'button' });
    ledger.noteRun('inst-1', 'run-1');
    tick(10); ledger.close('inst-1', 'done');
    const done = aiWorkList({ requests: ledger.list(), recordOf: () => record('inst-1', 'a', '詰めて', '3 か所詰めました'), phase: 'idle', tool: 'codex' });
    expect(done.items).toEqual([expect.objectContaining({ projectId: 'a', requestId: 'inst-1', state: 'done', detail: '3 か所詰めました', runs: 1, updatedAt: 1_010 })]);
    tick(10);
    const next = ledger.create({ ...A, source: 'terminal' });
    expect(aiWorkList({ requests: ledger.list(), recordOf: () => undefined, phase: 'working', tool: 'codex' }).items)
      .toEqual([expect.objectContaining({ requestId: next.id, state: 'working' })]);
  });
  it('取り消された依頼は、何か入れていた時だけ確認待ちとして残す（途中で止まった編集を見落とさない）', () => {
    const { ledger } = make();
    ledger.create({ ...A, id: 'inst-1', source: 'button' });
    ledger.create({ ...B, id: 'inst-2', source: 'button' });
    ledger.noteRun('inst-1', 'run-1');
    ledger.startGeneration('gen-2');
    expect(aiWorkList({ requests: ledger.list(), recordOf: () => undefined, phase: null, tool: null }).items)
      .toEqual([expect.objectContaining({ projectId: 'a', state: 'review', detail: 'AI が途中で止まりました。入った編集を確かめてください' })]);
  });
});
