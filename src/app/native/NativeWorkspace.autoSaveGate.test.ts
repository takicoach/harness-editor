import {expect,it} from 'vitest';
import {autoSaveGateOpen,type AutoSaveGateInput} from './autoSaveGate';

const open:AutoSaveGateInput={autoSave:true,externalChange:false,drafting:false,working:false,aiPaused:false,needsReview:false};

it('runs auto save when nothing that threatens the document is pending',()=>{
  expect(autoSaveGateOpen(open)).toBe(true);
});
it('keeps saving while only the AI heartbeat is offline (no offline input exists)',()=>{
  // 第1弾ステップ7の判定: AI 接続の offline は代理指標なので条件に入れない。入力に offline が無いこと自体が契約。
  expect(Object.keys(open).sort()).toEqual(['aiPaused','autoSave','drafting','externalChange','needsReview','working']);
  expect(autoSaveGateOpen(open)).toBe(true);
});
it('stops for each reason that can corrupt or race the saved document',()=>{
  for(const patch of [{autoSave:false},{externalChange:true},{drafting:true},{working:true},{aiPaused:true},{needsReview:true}] as const)
    expect(autoSaveGateOpen({...open,...patch}),JSON.stringify(patch)).toBe(false);
});
