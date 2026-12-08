/**
 * サーバーで 1 つだけ持つ「スリープさせない」（keepAwake.ts の KeepAwake）と、その作業中の判定。
 * 判定はここで配線する（plugin.ts で差し込まない）。試験 keepAwakeService.test.ts がこの配線を固定する。
 * 作業中 = 重い仕事（書き出し・文字起こしなど）が 1 つでも動いている、または知らせの届いている AI が作業中（aiKnownWorking）。
 */
import { aiAgentState } from './aiAgentState';
import { KeepAwake, aiKnownWorking, lastAiOutputAt } from './keepAwake';
import { heavyJobCounts } from './systemLoad';

export function keepAwakeBusy(): boolean {
  return heavyJobCounts().some(count => count() > 0) || aiKnownWorking(aiAgentState.current(), Date.now(), lastAiOutputAt());
}

export const keepAwake = new KeepAwake({ isBusy: keepAwakeBusy });
