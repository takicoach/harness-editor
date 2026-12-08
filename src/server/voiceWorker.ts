// 音声での指示の文字化を常駐させる。毎回の起動（Python の読み込み約 3 秒＋モデル約 3 秒）を払わないよう、
// scripts/transcribe.py --serve を 1 本だけ動かし続け、使われないまま idleMs たったら止めてメモリを返す。
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { resolvePythonBinAsync } from './resolvePython';

export class VoiceWorkerError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface VoiceWorkerOptions {
  /** 起動する実行ファイルと引数。Python が見つからなければ VoiceWorkerError('python-missing') を投げる。
   * paramsPath は文字起こし設定（turbo が無い時のモデル選び）。起動中のプロセスには効かない。 */
  command(signal: AbortSignal, paramsPath?: string): Promise<{ bin: string; args: string[] }>;
  /** 起動できなかった時（Python が入れ替わった等）に呼ぶ。 */
  onStartFailed?(): void;
  idleMs: number;
  readyTimeoutMs: number;
}

export interface VoiceTranscript { text: string; prompt: string }

interface Pending { resolve(value: VoiceTranscript): void; reject(error: Error): void }
interface Run {
  ready: Promise<void>;
  /** モデルの読み込みが終わったか。読み込み中は重い処理の 1 本として数える。 */
  loaded: boolean;
  child: ChildProcess | null;
  pending: Map<string, Pending>;
  closed: Promise<void>;
  stop(): Promise<void>;
}

export class VoiceWorker {
  private run: Run | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private busy = 0;
  private seq = 0;

  constructor(private readonly options: VoiceWorkerOptions) {}

  /** 録音を始めた時などに呼ぶ。失敗はここでは知らせず、次の transcribe が理由を返す。 */
  warm(paramsPath?: string): void {
    this.ensure(paramsPath).ready.then(() => this.scheduleIdle(), () => undefined);
  }

  isRunning(): boolean { return this.run !== null; }

  /** 起動してモデルを読み込んでいる最中か（重い処理の数に入れる）。 */
  isLoading(): boolean { return this.run !== null && !this.run.loaded; }

  async transcribe(wav: string, params: Record<string, unknown>, signal: AbortSignal, paramsPath?: string): Promise<VoiceTranscript> {
    signal.throwIfAborted();
    this.busy++;
    this.clearIdle();
    try {
      const run = this.ensure(paramsPath);
      // 起動待ちの間に中断されたら待つのをやめる（起動は次の録音のために続ける）。
      await new Promise<void>((done, fail) => {
        const onAbort = () => fail(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        run.ready.then(() => { signal.removeEventListener('abort', onAbort); done(); },
          (error: Error) => { signal.removeEventListener('abort', onAbort); fail(error); });
      });
      // 準備が済んだ後に終わっていたら、届かない依頼を送らずにすぐ失敗にする（次の録音で起動し直す）。
      if (this.run !== run) throw new VoiceWorkerError('transcribe-failed', '文字化の処理が終了しました。もう一度話してください');
      return await new Promise<VoiceTranscript>((done, fail) => {
        const id = String(++this.seq);
        // 文字化の途中では止められないので、プロセスごと止める。録音を読み終えたことを保証するため終了まで待つ。
        const onAbort = () => { run.pending.delete(id); void run.stop().then(() => fail(signal.reason)); };
        signal.addEventListener('abort', onAbort, { once: true });
        run.pending.set(id, {
          resolve: (value) => { signal.removeEventListener('abort', onAbort); done(value); },
          reject: (error) => { signal.removeEventListener('abort', onAbort); fail(error); },
        });
        run.child!.stdin!.write(`${JSON.stringify({ id, wav, params })}\n`);
      });
    } finally {
      this.busy--;
      this.scheduleIdle();
    }
  }

  /** 止めて、終わるまで待つ（サーバー停止時・使われない時）。 */
  async stop(): Promise<void> {
    this.clearIdle();
    await this.run?.stop();
  }

  private scheduleIdle(): void {
    this.clearIdle();
    if (this.busy || !this.run) return;
    this.idle = setTimeout(() => { void this.stop(); }, this.options.idleMs);
    this.idle.unref?.();
  }

  private clearIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }

  private ensure(paramsPath?: string): Run {
    if (this.run) return this.run;
    const resolving = new AbortController(), pending = new Map<string, Pending>();
    let stopped = false, killTimer: ReturnType<typeof setTimeout> | undefined, markClosed!: () => void;
    const closed = new Promise<void>((done) => { markClosed = done; });
    const run: Run = {
      child: null, pending, closed, loaded: false,
      ready: Promise.resolve(),
      stop: () => {
        stopped = true;
        resolving.abort(new VoiceWorkerError('aborted', '止めました'));
        const child = run.child;
        if (!child) { if (this.run === run) this.run = null; markClosed(); return closed; }
        if (!killTimer && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
          killTimer.unref?.();
        }
        return closed;
      },
    };
    this.run = run;
    run.ready = (async () => {
      const command = await this.options.command(resolving.signal, paramsPath);
      if (stopped) throw new VoiceWorkerError('aborted', '止めました');
      const child = spawn(command.bin, command.args, { stdio: ['pipe', 'pipe', 'pipe'] });
      run.child = child;
      await new Promise<void>((ready, failStart) => {
        let buffered = '', stderr = '', started = false;
        const readyTimer = setTimeout(() => { failStart(new VoiceWorkerError('timeout', '文字化の準備が時間内に終わりませんでした')); void run.stop(); }, this.options.readyTimeoutMs);
        readyTimer.unref?.();
        const onLine = (line: string) => {
          let event: { id?: unknown; phase?: unknown; text?: unknown; prompt?: unknown; error?: { code?: unknown; message?: unknown } };
          try { event = JSON.parse(line); } catch { return; }
          if (event.phase === 'ready') { started = true; run.loaded = true; clearTimeout(readyTimer); ready(); return; }
          if (event.phase === 'failed') {
            const code = typeof event.error?.code === 'string' ? event.error.code : 'transcribe-failed';
            failStart(new VoiceWorkerError(code, typeof event.error?.message === 'string' ? event.error.message : '文字化の準備に失敗しました'));
            return;
          }
          const waiting = typeof event.id === 'string' ? pending.get(event.id) : undefined;
          if (!waiting) return;
          pending.delete(event.id as string);
          if (event.error) waiting.reject(new VoiceWorkerError('transcribe-failed', typeof event.error.message === 'string' ? event.error.message : '文字にできませんでした'));
          else waiting.resolve({ text: typeof event.text === 'string' ? event.text : '', prompt: typeof event.prompt === 'string' ? event.prompt : '' });
        };
        child.stdin!.on('error', () => undefined);
        child.stdout!.setEncoding('utf8');
        child.stderr!.setEncoding('utf8');
        child.stdout!.on('data', (data: string) => {
          buffered += data;
          if (buffered.length > 1024 * 1024) { buffered = ''; void run.stop(); return; }
          const lines = buffered.split('\n');
          buffered = lines.pop()!;
          for (const line of lines) onLine(line);
        });
        child.stderr!.on('data', (data: string) => { stderr = (stderr + data).slice(-4000); });
        child.on('error', (error) => { failStart(new VoiceWorkerError('transcribe-failed', error.message)); });
        child.on('close', (code) => {
          clearTimeout(readyTimer);
          if (killTimer) clearTimeout(killTimer);
          if (this.run === run) { this.run = null; this.clearIdle(); }
          const reason = new VoiceWorkerError('transcribe-failed', stopped ? '文字化を止めました' : (stderr.trim().split('\n').pop() || `文字化の処理が終了しました（${code}）`));
          if (!started) failStart(reason);
          for (const waiting of pending.values()) waiting.reject(reason);
          pending.clear();
          markClosed();
        });
      });
    })();
    run.ready.catch((error: unknown) => {
      if (!stopped && !(error instanceof VoiceWorkerError && error.code === 'timeout')) this.options.onStartFailed?.();
      if (this.run === run && !run.child) { this.run = null; markClosed(); }
    });
    return run;
  }
}

const SCRIPT = resolve(import.meta.dirname, '..', '..', 'scripts', 'transcribe.py');
/** Python の探索は候補ごとに whisper を import して約 8 秒かかる。見つけたものを覚え、起動に失敗したら探し直す。 */
let knownPython: string | null = null;

export const voiceWorker = new VoiceWorker({
  async command(signal, paramsPath) {
    let python = knownPython;
    if (!python) {
      try { python = await resolvePythonBinAsync(signal); } catch (error) {
        throw new VoiceWorkerError('python-missing', error instanceof Error ? error.message : String(error));
      }
    }
    knownPython = python;
    return { bin: python, args: [SCRIPT, '--serve', ...(paramsPath ? ['--params', paramsPath] : []),
      ...(process.env.SME_TRANSCRIBE_MOCK === '1' ? ['--mock-backend'] : [])] };
  },
  onStartFailed: () => { knownPython = null; },
  idleMs: 10 * 60_000,
  readyTimeoutMs: 5 * 60_000,
});
