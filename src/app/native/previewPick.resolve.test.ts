import {describe,expect,it} from 'vitest';
import {AI_DRAFT_PICK_NOTICE,AI_PICK_NOTICE,LOCKED_PICK_NOTICE,TRIAL_PICK_NOTICE,pickAdmission,resolvePick,type PickModifiers} from './previewPick';

const none:PickModifiers={alt:false,shift:false,meta:false},alt={...none,alt:true},shift={...none,shift:true},meta={...none,meta:true};
const c=(clipId:string,locked=false)=>({clipId,trackId:locked?'locked':'v',locked});
const run=(over:Partial<Parameters<typeof resolvePick>[0]>)=>resolvePick({candidates:[c('front'),c('middle'),c('back')],selected:[],gesture:'click',modifiers:none,pressedClipId:'front',insideSelectedFrame:false,...over});
const keep={kind:'keep'} as const;

describe('inside the selected frame',()=>{
  const inside={insideSelectedFrame:true,selected:['middle']};
  it('click picks the front candidate, and does nothing when that is the selected one',()=>{
    expect(run(inside)).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
    expect(run({...inside,candidates:[c('middle'),c('back')]})).toEqual({selection:keep,drag:null,notice:null});
  });
  it('drag moves the selection, with snapping unless alt',()=>{
    expect(run({...inside,gesture:'drag'})).toEqual({selection:keep,drag:{snap:true},notice:null});
    expect(run({...inside,gesture:'drag',modifiers:alt})).toEqual({selection:keep,drag:{snap:false},notice:null});
  });
  it('alt click steps one behind the selected candidate and wraps to the front',()=>{
    expect(run({...inside,modifiers:alt})).toEqual({selection:{kind:'replace',ids:['back']},drag:null,notice:null});
    expect(run({...inside,modifiers:alt,selected:['back']})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
  });
  it('shift or command click toggles the front candidate; their drag does nothing',()=>{
    expect(run({...inside,modifiers:shift})).toEqual({selection:{kind:'replace',ids:['middle','front']},drag:null,notice:null});
    expect(run({...inside,modifiers:meta,selected:['front','middle']})).toEqual({selection:{kind:'replace',ids:['middle']},drag:null,notice:null});
    expect(run({...inside,modifiers:shift,gesture:'drag'})).toEqual({selection:keep,drag:null,notice:null});
  });
  it('keeps the selection when only padding of the frame is under the pointer',()=>{
    expect(run({...inside,candidates:[]})).toEqual({selection:keep,drag:null,notice:null});
  });
});

describe('on an unselected item',()=>{
  it('click selects it; drag selects and moves it only when it is still the pressed one',()=>{
    expect(run({})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
    expect(run({gesture:'drag'})).toEqual({selection:{kind:'replace',ids:['front']},drag:{snap:true},notice:null});
    expect(run({gesture:'drag',pressedClipId:'middle'})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
    expect(run({gesture:'drag',modifiers:alt})).toEqual({selection:{kind:'replace',ids:['front']},drag:{snap:false},notice:null});
  });
  it('alt click picks the front one when nothing selected is under the pointer',()=>{
    expect(run({modifiers:alt,selected:['elsewhere']})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
  });
  it('shift click adds it; shift drag does nothing',()=>{
    expect(run({modifiers:shift,selected:['elsewhere']})).toEqual({selection:{kind:'replace',ids:['elsewhere','front']},drag:null,notice:null});
    expect(run({modifiers:shift,gesture:'drag'})).toEqual({selection:keep,drag:null,notice:null});
  });
  it('a click on an already selected item outside the frame keeps a group; its drag moves the group',()=>{
    expect(run({selected:['front','x']})).toEqual({selection:keep,drag:null,notice:null});
    expect(run({selected:['front','x'],gesture:'drag'})).toEqual({selection:keep,drag:{snap:true},notice:null});
  });
});

describe('empty places, the backdrop and locked tracks',()=>{
  it('a plain click clears only the clip selection; drags and modified clicks do nothing',()=>{
    expect(run({candidates:[],pressedClipId:null})).toEqual({selection:{kind:'clear'},drag:null,notice:null});
    for(const over of [{gesture:'drag' as const},{modifiers:alt},{modifiers:shift}])
      expect(run({candidates:[],pressedClipId:null,...over})).toEqual({selection:keep,drag:null,notice:null});
  });
  it('locked candidates are skipped, and only-locked places explain why on click',()=>{
    expect(run({candidates:[c('lock',true),c('back')]}).selection).toEqual({kind:'replace',ids:['back']});
    for(const modifiers of [none,alt,shift])
      expect(run({candidates:[c('lock',true)],pressedClipId:null,modifiers})).toEqual({selection:keep,drag:null,notice:LOCKED_PICK_NOTICE});
    expect(run({candidates:[c('lock',true)],pressedClipId:null,gesture:'drag'})).toEqual({selection:keep,drag:null,notice:null});
  });
});

it('admits picks by the state table',()=>{
  const idle={saving:false,manipulationSaving:false,aiBusy:false,inspectorTrial:false,pendingDraft:false};
  expect(pickAdmission(idle)).toEqual({select:true,drag:true,notice:null});
  expect(pickAdmission({...idle,saving:true})).toEqual({select:false,notice:null});
  expect(pickAdmission({...idle,manipulationSaving:true})).toEqual({select:false,notice:null});
  expect(pickAdmission({...idle,aiBusy:true})).toEqual({select:true,drag:false,notice:AI_PICK_NOTICE});
  expect(pickAdmission({...idle,aiBusy:true,pendingDraft:true})).toEqual({select:false,notice:AI_DRAFT_PICK_NOTICE});
  expect(pickAdmission({...idle,inspectorTrial:true})).toEqual({select:true,drag:false,notice:TRIAL_PICK_NOTICE});
});

describe('on a line, arrow or angle (endpoint shapes: never moved as a box)',()=>{
  const line=[{...c('front'),endpoint:true},c('middle')];
  it('a 3px drag on an unselected one only selects it',()=>{
    expect(run({candidates:line,gesture:'drag'})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
    expect(run({candidates:line,gesture:'drag',modifiers:alt})).toEqual({selection:{kind:'replace',ids:['front']},drag:null,notice:null});
  });
  it('a 3px drag on a selected one does nothing',()=>{
    expect(run({candidates:line,gesture:'drag',selected:['front']})).toEqual({selection:keep,drag:null,notice:null});
    expect(run({candidates:line,gesture:'drag',selected:['front','x']})).toEqual({selection:keep,drag:null,notice:null});
  });
  it('inside a selected frame the frame still moves',()=>{
    expect(run({candidates:line,gesture:'drag',selected:['middle'],insideSelectedFrame:true})).toEqual({selection:keep,drag:{snap:true},notice:null});
  });
});
