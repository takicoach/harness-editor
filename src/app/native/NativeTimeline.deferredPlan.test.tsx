/** @vitest-environment jsdom */
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,render} from '@testing-library/react';
import * as scenePlan from '../../core/sequence/scenePlan';
import {fixture} from '../../core/sequence/fixtures';
import {applySequenceCommand} from '../../core/sequence/commands';
import {NativeTimeline} from './NativeTimeline';
vi.mock('./NativeFilmstrip',()=>({NativeFilmstrip:()=>null}));
vi.mock('./NativeWaveform',()=>({NativeWaveform:()=>null}));
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

// 第4弾: 文書が変わった直後の描画は直前の計画で先に描き、新しい文書の計画は急ぎでない描画で頼む（最終的には新しい文書の計画になる）。
it('eventually asks for the plan of the new document after a command, and never for another project\'s stale plan',async()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});
  const shared=vi.spyOn(scenePlan,'scenePlanFor'),document=fixture();
  const props={projectId:'p',waveform:'standard' as const,frame:0,selected:[],range:null,tool:'select' as const,zoom:1,snap:false,onSelect:vi.fn(),onRange:vi.fn(),onSeek:vi.fn(),onDrop:vi.fn(),onCommand:vi.fn(async()=>true)};
  const ui=render(<NativeTimeline {...props} document={document}/>);
  expect(shared).toHaveBeenCalledWith(document);
  const next=applySequenceCommand(document,{type:'delete',clipIds:['music']});
  await act(async()=>{ui.rerender(<NativeTimeline {...props} document={next}/>);});
  expect(shared).toHaveBeenCalledWith(next);
  // 別の案件の文書に切り替わった時は、その描画で新しい文書の計画を頼む（古い計画で描かない）。
  const other={...fixture(),id:'another'};
  shared.mockClear();
  await act(async()=>{ui.rerender(<NativeTimeline {...props} document={other}/>);});
  expect(shared.mock.calls[0]?.[0]).toBe(other);
});
