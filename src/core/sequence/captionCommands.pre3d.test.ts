import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { captionCommandTarget, captionResultFingerprint, isRegisteredCaption, pre3dCaptionCases } from './captionCommands.pre3d.fixture';

/**
 * 速度の登録が無い字幕の分割・結合（split-caption / merge-captions）の結果を、3d の前（2b080d07）の実装の結果と比べる（最終レビュー M-7）。
 * 3d の前は split と update-clip の束（結合は delete・trim・update-clip の束）を通っていた。今は rebuild を直接呼ぶ。
 * 3d の前の結果は golden.json に写してある。作り直す時は scripts/caption-commands-pre3d-golden.ts の手順で、2b080d07 の実装から写す。
 */
const GOLDEN_PATH = new URL('./__fixtures__/caption-commands-pre3d/golden.json', import.meta.url);

it('速度の登録が無い字幕の分割・結合は、3d の前（2b080d07）の実装と同じ結果になる', () => {
  const list = pre3dCaptionCases();
  // 比べているのが「登録の無い字幕」の経路であることを先に確かめる。
  expect(list.filter(item => isRegisteredCaption(item.document, captionCommandTarget(item.command)))).toEqual([]);
  const expected = (JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as { results: Record<string, string> }).results;
  expect(Object.keys(expected)).toEqual(list.map(item => item.name));
  // 成功と失敗の両方を比べている（全部が失敗なら比べた事にならない）。
  expect(Object.values(expected).filter(value => !value.startsWith('error:')).length).toBeGreaterThan(40);
  expect(Object.values(expected).filter(value => value.startsWith('error:')).length).toBeGreaterThan(5);
  for (const item of list) expect({ name: item.name, result: captionResultFingerprint(applySequenceCommand, item) }).toEqual({ name: item.name, result: expected[item.name] });
});
// 違いが 1 件ある（直さずに .sdd/final-fix-B-report.md に報告）: 2 倍速で終端より後へはみ出した、登録の無い字幕の結合。
// 3d の前は結合して終端を伸ばし、今は「速度基準から再生成した完成尺が現在の文書と一致しません」で断る。
it.todo('2 倍速で終端より後へはみ出した、登録の無い字幕の結合（3d の前は結合、今は断る。持ち主の判断待ち）');
