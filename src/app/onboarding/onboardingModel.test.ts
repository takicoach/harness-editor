/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { AI_SETUP_SEEN_KEY } from '../setup/aiSetupFirstRun';
import { isLastOnboardingStep, markOnboardingDone, ONBOARDING_DONE_KEY, ONBOARDING_STEPS, onboardingDone, onboardingProgressLabel, onboardingStep } from './onboardingModel';

afterEach(() => localStorage.clear());

describe('onboardingModel', () => {
  it('5 段（AI・明るさ・案件の保存先・素材置場・最初の案件）を仕様の順に持つ', () => {
    expect(ONBOARDING_STEPS.map(step => step.id)).toEqual(['ai', 'theme', 'projects', 'library', 'create']);
  });

  it('次へ・戻るで 1 段ずつ動き、端では止まる', () => {
    expect(onboardingStep(0, { type: 'back' })).toBe(0);
    expect(onboardingStep(0, { type: 'next' })).toBe(1);
    expect(onboardingStep(3, { type: 'back' })).toBe(2);
    expect(onboardingStep(4, { type: 'next' })).toBe(4);
    expect(onboardingStep(1, { type: 'go', index: 9 })).toBe(4);
    expect(onboardingStep(1, { type: 'go', index: -3 })).toBe(0);
  });

  it('最後の段と「n / 5」の文字', () => {
    expect(isLastOnboardingStep(3)).toBe(false);
    expect(isLastOnboardingStep(4)).toBe(true);
    expect(onboardingProgressLabel(1)).toBe('2 / 5');
  });

  it('済んだ記録はこの記録と AI の準備の初回の記録の両方を立てる', () => {
    expect(onboardingDone()).toBe(false);
    markOnboardingDone();
    expect(onboardingDone()).toBe(true);
    expect(localStorage.getItem(ONBOARDING_DONE_KEY)).toBe('{"v":1,"done":true}');
    expect(localStorage.getItem(AI_SETUP_SEEN_KEY)).not.toBeNull();
  });
});
