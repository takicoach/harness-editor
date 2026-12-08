import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePythonBin } from '../src/server/resolvePython';

const SCRIPT = resolve(import.meta.dirname, 'transcribe.py');

function runScript(args: string[]): { stdout: string; code: number } {
  const python = resolvePythonBin();
  try {
    const stdout = execFileSync(python, [SCRIPT, ...args], { encoding: 'utf8' });
    return { stdout, code: 0 };
  } catch (e: unknown) {
    const err = e as { stdout?: string; status?: number };
    return { stdout: err.stdout ?? '', code: err.status ?? 1 };
  }
}

describe('scripts/transcribe.py', () => {
  it('--mock-backend で固定の JSON Lines を出して exit 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcribe-test-'));
    const out = join(dir, 'transcript.json');
    try {
      const { stdout, code } = runScript([
        '--mock-backend', '--video', '/dev/null', '--out', out,
      ]);
      expect(code).toBe(0);
      const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.map((l) => l.phase)).toEqual([
        'loading-model', 'analyzing', 'writing', 'completed',
      ]);
      const written = JSON.parse(readFileSync(out, 'utf8'));
      expect(written.words.length).toBeGreaterThan(0);
      expect(typeof written.duration_ms).toBe('number');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--serve --mock-backend は準備完了を出し、依頼ごとに id つきで答え、stdin が閉じたら終わる', () => {
    const dir = mkdtempSync(join(tmpdir(), 'transcribe-serve-'));
    const wav = join(dir, 'voice.wav');
    try {
      writeFileSync(wav, 'not really audio');
      const input = [
        JSON.stringify({ id: '1', wav, params: { initial_prompt: 'ゴルフ', model: 'tiny' } }),
        'not json',
        JSON.stringify({ id: '2', wav: join(dir, 'missing.wav'), params: {} }),
      ].join('\n') + '\n';
      const stdout = execFileSync(resolvePythonBin(), [SCRIPT, '--serve', '--mock-backend'], { encoding: 'utf8', input });
      const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({ phase: 'ready' });
      expect(lines[1]).toEqual({ id: '1', text: 'ゆる素振り', prompt: 'ゴルフ' });
      expect(lines[2]).toMatchObject({ id: '2', error: { code: 'unknown' } });
      expect(lines).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('音声の常駐は turbo が手元に無ければ取りに行かず、文字起こし設定のモデル（無ければ既定）を使う', () => {
    const empty = mkdtempSync(join(tmpdir(), 'transcribe-voice-model-'));
    try {
      const code = [
        'import importlib.util, json, sys',
        `spec = importlib.util.spec_from_file_location("tr", ${JSON.stringify(SCRIPT)})`,
        'tr = importlib.util.module_from_spec(spec); spec.loader.exec_module(tr)',
        'print(json.dumps([tr.voice_model("mlx-whisper", {"model": "mlx-community/whisper-small-mlx"}), tr.voice_model("mlx-whisper", {}),',
        '  tr.voice_model("openai-whisper", {"model": "small"}), tr.voice_model("openai-whisper", {})]))',
      ].join('\n');
      const stdout = execFileSync(resolvePythonBin(), ['-B', '-c', code], { encoding: 'utf8', env: { ...process.env, HOME: empty, HF_HUB_CACHE: empty, HF_HUB_OFFLINE: '1' } });
      expect(JSON.parse(stdout.trim().split('\n').pop()!)).toEqual(['mlx-community/whisper-small-mlx', 'mlx-community/whisper-large-v3-mlx', 'small', 'large-v3']);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('--video が無いと exit 1 と failed イベント', () => {
    const { stdout, code } = runScript(['--mock-backend', '--out', '/tmp/x.json']);
    expect(code).toBe(1);
    const last = stdout.trim().split('\n').map((l) => JSON.parse(l)).pop();
    expect(last?.phase).toBe('failed');
  });

  it('--detect-backend で利用可能 backend を出力（mlx > openai の優先順位）', () => {
    const { stdout, code } = runScript(['--detect-backend']);
    // mlx-whisper か openai-whisper のいずれかが入っていれば 0
    // どちらも入っていなければ failed
    if (code === 0) {
      expect(stdout.trim()).toMatch(/^(mlx-whisper|openai-whisper)$/);
    } else {
      const ev = JSON.parse(stdout.trim().split('\n').pop()!);
      expect(ev.phase).toBe('failed');
      expect(ev.error.code).toBe('no-whisper-backend');
    }
  });
});
