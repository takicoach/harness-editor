import { expect, it } from 'vitest';
import { applySequenceCommandDetailed } from './commands';
import { sequenceContentBytes } from './validate';
import { fixture } from './fixtures';
import { rational as r } from './time';
import { ScenePlan } from './scenePlan';

/** 第4弾: 連続する計画は、触っていない文字起こしの写しと単語索引を再利用しても同じ発話区間を作る。同じ文書を書き換えて計画し直す呼び手は従来どおり全部作り直す。 */
const withTranscript = () => {
  const doc = fixture();
  doc.transcripts = [{ assetId: 'source', streamIndex: 1, words: [
    { id: 'w1', text: 'あ', start: r(1), end: r(2) }, { id: 'w2', text: 'い', start: r(3), end: r(4) }, { id: 'w3', text: 'う', start: r(5), end: r(6) }] }];
  return doc;
};
it('builds the same speech regions for the result of a command as a fresh plan would', () => {
  const doc = withTranscript();
  // session・画面と同じ流れ: 入力の内容バイトは既知として渡す（渡さないと入力の写しを作り直し、前の計画の写しと別のオブジェクトになる）。
  const known = sequenceContentBytes(doc);
  const first = new ScenePlan(doc);
  const next = applySequenceCommandDetailed(doc, { type: 'delete', clipIds: ['music'] }, known).document;
  const chained = new ScenePlan(next);
  const fresh = new ScenePlan(structuredClone(next));
  expect(chained.speechRegions).toEqual(fresh.speechRegions);
  expect(chained.speechRegions.length).toBe(first.speechRegions.length);
  expect(chained.document.transcripts).toEqual(first.document.transcripts);
  expect(Object.isFrozen(chained.document.transcripts[0]!.words)).toBe(true);
  // 触っていない音声クリップの発話区間は前の計画のものを再利用する（単語を見直さない）。
  expect(first.speechWordVisits).toBeGreaterThan(0);
  expect(chained.speechWordVisits).toBe(0);
});
it('re-planning the same document object after an in-place change sees the change', () => {
  const doc = withTranscript();
  const before = new ScenePlan(doc).speechRegions.length;
  doc.transcripts[0]!.words.push({ id: 'w4', text: 'え', start: r(7), end: r(8) });
  const after = new ScenePlan(doc);
  expect(after.speechRegions.length).toBe(before + 1);
});
it('re-planning a document that carries edit notes after an in-place change sees the change (Codex P2)', () => {
  const doc = { ...withTranscript(), editNotes: [] as never[] };
  const first = new ScenePlan(doc);
  expect(first.document.clips[0]!.name).toBe('映像');
  doc.clips[0]!.name = '書き換え後';
  doc.transcripts[0]!.words.push({ id: 'w4', text: 'え', start: r(7), end: r(8) });
  const again = new ScenePlan(doc);
  expect(again.document.clips[0]!.name).toBe('書き換え後');
  expect(again.speechRegions.length).toBe(first.speechRegions.length + 1);
});
