import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {captionTracks,planCaptionRestyle,restyledClip} from './captionRestyle';
import {DEFAULT_TEXT_APPEARANCE,type SequenceClip,type SequenceDocument} from './model';
import {rational as r} from './time';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';

const telop=(id:string,start:number,extra:Partial<SequenceClip>={},appearance:object|null={}):SequenceClip=>({id,name:id,trackId:'cap',startFrame:start,durationFrames:30,
  clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'telop',data:{text:id},...(appearance?{textMode:'free' as const,appearance:{...DEFAULT_TEXT_APPEARANCE,...appearance}}:{})},...extra}) as SequenceClip;
function doc(count=3):SequenceDocument{
  const free=Array.from({length:count},(_,n)=>telop(`a${n}`,n*30));
  return {schemaVersion:2,id:'d',name:'n',revision:0,fps:r(30),resolution:{width:1920,height:1080},sequenceEndFrame:count*30+300,background:'#000',assets:[],
    transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},
    tracks:[{id:'cap',kind:'visual',name:'字幕',enabled:true},{id:'head',kind:'visual',name:'見出し',enabled:true}],
    clips:[...free,telop('hand',count*30,{},{color:'#ff0000'}),telop('comp',count*30+30,{},null),
      telop('moving',count*30+60,{visual:{layout:{...DEFAULT_MAIN_LAYOUT},opacity:1,keyframes:[{frame:r(0),value:{position:{x:0,y:0}}},{frame:r(10),value:{position:{x:0,y:0.1}}}]}}),
      {id:'title',name:'タイトル',trackId:'head',startFrame:0,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'title',data:{text:'t'},style:{top:0,left:0,fontSize:40}}} as SequenceClip]} as SequenceDocument;
}
const style={color:'#ffdc00',glyphHeightRatio:0.05,band:null};

it('plans free captions on the busiest track and lists every skip with its reason',()=>{
  expect(captionTracks(doc())[0]).toMatchObject({trackId:'cap',freeCount:5});
  const plan=planCaptionRestyle(doc(),style);
  expect(plan.targets.map(t=>t.clipId)).toEqual(['a0','a1','a2']);
  expect(Object.fromEntries(plan.skipped.map(s=>[s.clipId,s.reason]))).toEqual({title:'title',hand:'hand-adjusted',comp:'component',moving:'position-keys'});
  // 字が小さくなると行の余白も縮み、字の下端が 1px 下がる（位置の行も出る）。
  expect(plan.targets[0]!.changes).toEqual([{label:'文字の大きさ',before:{parts:[{text:'64px'}]},after:{parts:[{text:'60px'}]}},
    {label:'文字色',before:{parts:[{text:'白',swatch:'#ffffff'}],detail:'#ffffff'},after:{parts:[{text:'黄色',swatch:'#ffdc00'}],detail:'#ffdc00'}},
    {label:'位置',before:{parts:[{text:'下から 11.5%'}]},after:{parts:[{text:'下から 11.4%'}]}}]);
});
it('applies to all targets as one command, keeps unmeasured fields, and never touches skipped clips',()=>{
  const before=doc(),next=applySequenceCommand(before,{type:'restyle-captions',clipIds:['a0','a1','a2'],style});
  for(const id of ['a0','a1','a2']){const c=next.clips.find(x=>x.id===id)!;
    expect(c.content.kind==='telop'&&c.content.appearance).toMatchObject({color:'#ffdc00',fontSize:60,lineHeight:1.4,align:'center',background:'transparent'});}
  for(const id of ['hand','comp','moving','title'])expect(next.clips.find(c=>c.id===id)).toEqual(before.clips.find(c=>c.id===id));
});
it('refuses a clip the plan skips (component, moving) and leaves the document unchanged; a hand-adjusted caption passes only when chosen',()=>{
  const before=doc();
  for(const id of ['comp','moving','title'])expect(()=>applySequenceCommand(before,{type:'restyle-captions',clipIds:['a0',id],style})).toThrow(/当てられません/);
  expect(before).toEqual(doc());
  // 当てる側の欄に入れただけの手直しの字幕は飛ばし、includeHandAdjusted で明示した時だけ当てる。
  expect(applySequenceCommand(before,{type:'restyle-captions',clipIds:['a0','hand'],style}).clips.find(c=>c.id==='hand')).toEqual(before.clips.find(c=>c.id==='hand'));
  const next=applySequenceCommand(before,{type:'restyle-captions',clipIds:['a0'],includeHandAdjusted:['hand'],style});
  expect(next.clips.find(c=>c.id==='hand')!.content).toMatchObject({appearance:{color:'#ffdc00'}});
});
it('changes 120 captions in one command (beyond the 50-leaf batch budget)',()=>{
  const many=doc(120),ids=planCaptionRestyle(many,style).targets.map(t=>t.clipId);
  expect(ids).toHaveLength(120);
  const next=applySequenceCommand(many,{type:'restyle-captions',clipIds:ids,style});
  expect(next.clips.filter(c=>c.content.kind==='telop'&&c.content.appearance?.color==='#ffdc00')).toHaveLength(120);
});
it('moves the caption to the measured height through layout.position.y',()=>{
  const next=applySequenceCommand(doc(),{type:'restyle-captions',clipIds:['a0'],style:{bottomRatio:0.1}});
  const c=next.clips.find(x=>x.id==='a0')!;
  expect(c.visual?.layout.position.y).toBeCloseTo((100-(108-8-(1.4-0.9)*64/2))*2/1080,4);
});
it('reaches a top caption with the free-text placement instead of stopping at mid-frame',()=>{
  const next=applySequenceCommand(doc(),{type:'restyle-captions',clipIds:['a0'],style:{bottomRatio:0.85}});
  const y=next.clips.find(x=>x.id==='a0')!.visual!.layout.position.y;
  expect(y).toBeLessThan(-1);
  const row=planCaptionRestyle(doc(),{bottomRatio:0.85}).targets[0]!.changes.find(c=>c.label==='位置')!;
  expect(row.after).toEqual({parts:[{text:'下から 85.0%'}]});
});
it('fits converted values to the document limits and says so in the preview (4K, thick outline and wide band)',()=>{
  const big={...doc(),resolution:{width:3840,height:2160}} as SequenceDocument;
  const heavy={outlines:[{color:'#000000',widthRatio:0.04}],band:{color:'#000000',padXRatio:0.1,padYRatio:0.02,radiusRatio:0},shadow:{color:'#000000',xRatio:0.05,yRatio:0.05,blurRatio:0.05}};
  const edited=restyledClip(big,big.clips[0]!,heavy),a=edited.content.kind==='telop'?edited.content.appearance!:null;
  expect(a!.outlines).toEqual([{color:'#000000',width:60}]);
  expect(a!.band).toMatchObject({padX:200,padY:43.2});
  expect(a!.shadow).toMatchObject({x:108,y:108,blur:100});
  const rows=planCaptionRestyle(big,heavy).targets[0]!.changes;
  for(const label of ['縁取り','帯','影'])expect(rows.find(c=>c.label===label)!.note).toBe('上限に合わせました');
  expect(()=>applySequenceCommand(big,{type:'restyle-captions',clipIds:['a0'],style:heavy})).not.toThrow();
});
it('caps the font size at the document limit when the clip is scaled down',()=>{
  const small=doc();small.clips[0]={...small.clips[0]!,visual:{layout:{...DEFAULT_MAIN_LAYOUT,scale:0.2},opacity:1,keyframes:[]}};
  const edited=restyledClip(small,small.clips[0]!,{glyphHeightRatio:0.3});
  expect(edited.content.kind==='telop'&&edited.content.appearance!.fontSize).toBe(1000);
});
it('shows outline thickness and colour in plain words with the numbers as detail',()=>{
  const row=planCaptionRestyle(doc(),{outlines:[{color:'#000000',widthRatio:6/1080}]}).targets[0]!.changes.find(c=>c.label==='縁取り')!;
  expect(row.before).toEqual({parts:[{text:'なし'}]});
  expect(row.after).toEqual({parts:[{text:'黒・太い',swatch:'#000000'}],detail:'#000000 6px'});
});
it('skips a caption moved sideways, rotated, or with its own alignment or line height (compared with the track\'s usual look)',()=>{
  const base=doc(6),layout={...DEFAULT_MAIN_LAYOUT};
  base.clips[1]={...base.clips[1]!,visual:{layout:{...layout,position:{x:0.3,y:0}},opacity:1,keyframes:[]}};
  base.clips[2]={...base.clips[2]!,visual:{layout:{...layout,rotation:8},opacity:1,keyframes:[]}};
  const withAppearance=(c:SequenceClip,extra:object)=>({...c,content:{...c.content,appearance:{...(c.content as {appearance:object}).appearance,...extra}}}) as SequenceClip;
  base.clips[3]=withAppearance(base.clips[3]!,{align:'left'});
  base.clips[4]=withAppearance(base.clips[4]!,{lineHeight:1.8});
  const plan=planCaptionRestyle(base,style);
  expect(plan.targets.map(t=>t.clipId)).toEqual(['a0','a5']);
  expect(plan.skipped.filter(s=>s.reason==='hand-adjusted').map(s=>s.clipId)).toEqual(['a1','a2','a3','a4','hand']);
});
it('reads the current position with the caption\'s own anchor and lists an anchor change',()=>{
  const centered=doc(3);
  centered.clips=centered.clips.map(c=>c.id.startsWith('a')&&c.content.kind==='telop'?{...c,content:{...c.content,appearance:{...c.content.appearance!,box:{width:0.85,anchor:'center'}}}} as SequenceClip:c);
  const rows=planCaptionRestyle(centered,{bottomRatio:0.1}).targets[0]!.changes;
  // 真ん中寄せ・1 行: 字の下端は中心から 帯の高さの半分(105.6/2) − 字の下の余白(8+0.5×64/2) = 28.8px 下。
  expect(rows.find(c=>c.label==='位置')).toEqual({label:'位置',before:{parts:[{text:'下から 47.3%'}]},after:{parts:[{text:'下から 10.0%'}]}});
  expect(rows.find(c=>c.label==='位置の基準')).toEqual({label:'位置の基準',before:{parts:[{text:'画面の真ん中'}]},after:{parts:[{text:'画面の下から'}]}});
});
it('treats an omitted setting and the same setting written as its default as the same look',()=>{
  const mixed=doc(4),layout={...DEFAULT_MAIN_LAYOUT};
  const withAppearance=(c:SequenceClip,extra:object)=>({...c,content:{...c.content,appearance:{...(c.content as {appearance:object}).appearance,...extra}}}) as SequenceClip;
  mixed.clips[0]=withAppearance(mixed.clips[0]!,{skewDeg:0});
  mixed.clips[1]={...mixed.clips[1]!,visual:{layout,opacity:1,keyframes:[]}};
  mixed.clips[2]=withAppearance({...mixed.clips[2]!,visual:{layout,opacity:1,keyframes:[],propertyKeyframes:{}}} as SequenceClip,{skewDeg:0});
  const {strokeWidth:_omit,...withoutStroke}=(mixed.clips[3]!.content as unknown as {appearance:Record<string,unknown>}).appearance;
  mixed.clips[3]={...mixed.clips[3]!,content:{...mixed.clips[3]!.content,appearance:withoutStroke}} as unknown as SequenceClip;
  expect(planCaptionRestyle(mixed,style).targets.map(t=>t.clipId)).toEqual(['a0','a1','a2','a3']);
});
