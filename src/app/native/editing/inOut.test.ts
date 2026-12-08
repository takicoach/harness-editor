import { describe, expect, it } from 'vitest';
import { NO_MARKS, OUT_INCLUDES_PLAYHEAD_FRAME, clearIn, clearOut, markIn, markOut, markedRange } from './inOut';

describe('イン点・アウト点', () => {
  it('I と O で範囲ができ、アウトのコマを含む', () => {
    const marks = markOut(markIn(NO_MARKS, 60), 150);
    expect(marks).toEqual({ inFrame: 60, outFrame: 150 });
    expect(markedRange(marks, 2400)).toEqual({ startFrame: 60, endFrame: 151 });
  });
  it('片方だけなら先頭・末尾まで', () => {
    expect(markedRange(markIn(NO_MARKS, 60), 2400)).toEqual({ startFrame: 60, endFrame: 2400 });
    expect(markedRange(markOut(NO_MARKS, 150), 2400)).toEqual({ startFrame: 0, endFrame: 151 });
  });
  it('アウトより後ろにインを打つとアウトが消え、インより前にアウトを打つとインが消える', () => {
    expect(markIn({ inFrame: 10, outFrame: 50 }, 80)).toEqual({ inFrame: 80, outFrame: null });
    expect(markOut({ inFrame: 80, outFrame: null }, 20)).toEqual({ inFrame: null, outFrame: 20 });
  });
  it('イン点・アウト点を片方ずつ、または両方消す', () => {
    const marks = { inFrame: 60, outFrame: 150 };
    expect(clearIn(marks)).toEqual({ inFrame: null, outFrame: 150 });
    expect(clearOut(marks)).toEqual({ inFrame: 60, outFrame: null });
    expect(clearIn(NO_MARKS)).toEqual(NO_MARKS);
  });
  it('印が無い・尺の外は null、尺を越えるアウトは尺で止める', () => {
    expect(markedRange(NO_MARKS, 2400)).toBeNull();
    expect(markedRange({ inFrame: 2400, outFrame: null }, 2400)).toBeNull();
    expect(markedRange({ inFrame: 2300, outFrame: 2500 }, 2400)).toEqual({ startFrame: 2300, endFrame: 2400 });
  });
  it('アウト点は再生ヘッドのコマを含む前提（実機 XML の OP01 で確かめる。Task 14）', () => { expect(OUT_INCLUDES_PLAYHEAD_FRAME).toBe(true); });
});
