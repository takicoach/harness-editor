import { describe, it, expect } from 'vitest';
import { nextTerminalPhase, type Phase } from './claudeTerminalState';

describe('nextTerminalPhase', () => {
  const cases: Array<[Phase, Parameters<typeof nextTerminalPhase>[1], Phase]> = [
    ['checking', { type: 'status', installed: true }, 'starting'],
    ['checking', { type: 'status', installed: false }, 'need-install'],
    ['need-install', { type: 'install-start' }, 'installing'],
    ['installing', { type: 'install-status', phase: 'done' }, 'checking'],
    ['checking', { type: 'status', installed: true, login: 'missing' }, 'need-login'],
    ['checking', { type: 'status', installed: true, login: 'unknown' }, 'starting'],
    ['need-login', { type: 'login-open' }, 'starting'],
    ['connected', { type: 'login-open' }, 'connected'],
    ['installing', { type: 'install-status', phase: 'failed' }, 'install-failed'],
    ['installing', { type: 'install-status', phase: 'running' }, 'installing'],
    ['starting', { type: 'ws-auth-ok' }, 'connected'],
    ['connected', { type: 'ws-exit', code: 0 }, 'exited'],
    ['connected', { type: 'ws-exit', code: 1, reason: 'auth' }, 'need-login'],
    ['connected', { type: 'ws-takeover' }, 'takeover'],
    ['exited', { type: 'restart' }, 'starting'],
    ['install-failed', { type: 'install-start' }, 'installing'],
    ['starting', { type: 'fail', message: 'AI への接続に失敗しました' }, 'failed'],
    ['connected', { type: 'fail', message: 'AI への接続に失敗しました' }, 'failed'],
    ['failed', { type: 'restart' }, 'starting'],
    ['checking', { type: 'fail', message: 'AI への接続に失敗しました' }, 'checking'],
  ];
  for (const [from, ev, to] of cases) {
    it(`${from} + ${ev.type} → ${to}`, () => {
      expect(nextTerminalPhase(from, ev)).toBe(to);
    });
  }
  it('未知の組み合わせは現状維持', () => {
    expect(nextTerminalPhase('connected', { type: 'install-start' })).toBe('connected');
  });

  it('connected からの restart（ツール切替）で starting に戻る', () => {
    expect(nextTerminalPhase('connected', { type: 'restart' })).toBe('starting');
  });

  describe('recheck（「AI の準備」の後の読み直し・計画 B2c）', () => {
    it('導入・ログインの案内の段だけ checking へ戻る', () => {
      for (const from of ['need-install', 'install-failed', 'need-login'] as const) {
        expect(nextTerminalPhase(from, { type: 'recheck' })).toBe('checking');
      }
    });
    it('それ以外の段は変えない（動いている端末を止めない・導入中の進み方を変えない）', () => {
      for (const from of ['checking', 'installing', 'starting', 'connected', 'exited', 'takeover', 'failed'] as const) {
        expect(nextTerminalPhase(from, { type: 'recheck' })).toBe(from);
      }
    });
    it('戻った後は、読み直した状態で先へ進む', () => {
      const back = nextTerminalPhase('need-login', { type: 'recheck' });
      expect(nextTerminalPhase(back, { type: 'status', installed: true, login: 'ok' })).toBe('starting');
    });
  });
});
