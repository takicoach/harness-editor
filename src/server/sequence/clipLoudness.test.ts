import {expect,it} from 'vitest';
import {normalizationGainDb} from './clipLoudness';
it('uses the audio role target without making the measured true peak clip',()=>{
  expect(normalizationGainDb('speech',-26,-15)).toBe(10);
  expect(normalizationGainDb('music',-26,-15)).toBe(3);
  expect(normalizationGainDb('effect',-42,-5)).toBe(3.5);
  expect(normalizationGainDb('speech',-Infinity,-Infinity)).toBeNull();
});
