import { applySequenceCommand, type SequenceCommand } from '../../../core/sequence/commands';
import { clipEnd, type SequenceDocument } from '../../../core/sequence/model';
import { nativeSpeedRate } from '../../../core/sequence/speedCommandValidation';
import { divideTime, rational } from '../../../core/sequence/time';
import { clipSpeedEdit } from '../NativeClipSpeedDialog';

export function planRateStretch(doc: SequenceDocument, clipId: string, edge: 'start' | 'end', frame: number,
  locks: ReadonlySet<string>): SequenceCommand {
  const clip = doc.clips.find(item => item.id === clipId);
  const edit = clip && !clip.speed ? clipSpeedEdit(doc, clip, locks) : null;
  if (!edit || !clip) throw new Error('このクリップは端から速度を変えられません。素材の種類やトラックのロックを確認してください。');

  const start = edge === 'start' ? frame : clip.startFrame;
  const duration = (edge === 'end' ? frame : clipEnd(clip)) - start;
  if (!Number.isSafeInteger(frame) || start < 0 || duration < 1) throw new Error('クリップの長さは1コマ以上にしてください。');

  const rate = nativeSpeedRate(divideTime(edit.exposure, rational(duration)));
  if (edit.duration(rate) !== duration) throw new Error('この長さに合わせられません。端の位置を変えてください。');
  const speed = edit.operation(rate);

  const deltaFrames = start - clip.startFrame;
  const move: SequenceCommand = {type:'move', clipIds:[clip.id], deltaFrames, linked:true};
  const speedCommands = speed.type === 'batch' ? speed.commands : [speed];
  // Shorten before moving the start right. Move left before extending across the old end.
  const command: SequenceCommand = deltaFrames === 0 ? speed : {type:'batch',
    commands: deltaFrames < 0 ? [move, ...speedCommands] : [...speedCommands, move]};
  applySequenceCommand(doc, command);
  return command;
}
