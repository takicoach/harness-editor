import {expect,it} from 'vitest';
import {revealRowDelta} from './timelineReveal';

const view={top:100,bottom:400};
it('does not scroll when the row is visible',()=>expect(revealRowDelta(view,{top:130,bottom:170})).toBe(0));
it('scrolls up to show a row hidden above the panel',()=>expect(revealRowDelta(view,{top:80,bottom:120})).toBe(-20));
it('scrolls down to show a row below the panel',()=>expect(revealRowDelta(view,{top:380,bottom:420})).toBe(20));
it('aligns a row taller than the panel to the top',()=>expect(revealRowDelta(view,{top:200,bottom:900})).toBe(100));
