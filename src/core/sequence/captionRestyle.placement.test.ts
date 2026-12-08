import {expect,it} from 'vitest';
import {applySequenceCommand} from './commands';
import {planCaptionRestyle} from './captionRestyle';
import {DEFAULT_TEXT_APPEARANCE,type SequenceClip,type SequenceDocument,type TextAppearance} from './model';
import {rational as r} from './time';
import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {bottomRatioForLayoutY,captionEdges,layoutYForBottomRatio} from '../style/captionGeometry';

const hd={width:1920,height:1080};
/** 置き場所の判定の試験用。text の \n が行数。 */
const caption=(id:string,start:number,text:string,y:number,appearance:Partial<TextAppearance>={}):SequenceClip=>({id,name:id,trackId:'cap',startFrame:start,durationFrames:30,
  clock:{offset:r(0),rate:r(1),duration:r(30)},content:{kind:'telop',data:{text},textMode:'free',appearance:{...DEFAULT_TEXT_APPEARANCE,...appearance}},
  visual:{layout:{...DEFAULT_MAIN_LAYOUT,position:{x:0,y}},opacity:1,keyframes:[]}}) as SequenceClip;
const docOf=(clips:SequenceClip[]):SequenceDocument=>({schemaVersion:2,id:'d',name:'n',revision:0,fps:r(30),resolution:hd,sequenceEndFrame:clips.length*30+300,background:'#000',assets:[],
  transcripts:[],transitions:[],ducking:{enabled:false,strength:'mid'},tracks:[{id:'cap',kind:'visual',name:'字幕',enabled:true}],clips}) as SequenceDocument;
const skippedOf=(doc:SequenceDocument)=>planCaptionRestyle(doc,{color:'#ffdc00'}).skipped.map(s=>`${s.clipId}:${s.reason}`);

it('does not call the imported per-line-count placement hand-adjusted (飛距離の地図 文字大: 1 行 y=0.0652・2 行 y=0.147, block centres equal)',()=>{
  const a={fontSize:68,lineHeight:1.3,letterSpacing:1.36,fontWeight:700};
  const clips=[...Array.from({length:4},(_,n)=>caption(`one${n}`,n*30,'一行',0.0652,a)),...Array.from({length:5},(_,n)=>caption(`two${n}`,120+n*30,'一行目\n二行目',0.147,a))];
  expect(skippedOf(docOf(clips))).toEqual([]);
});
it('treats centre-anchored 1-line and 2-line captions that share the visual bottom edge as the same placement',()=>{
  const a:Partial<TextAppearance>={box:{width:0.85,anchor:'center'}},m={fontSize:64,lineHeight:1.4,padY:8,scale:1,anchor:'center' as const};
  const y1=layoutYForBottomRatio(0.2,hd,{...m,lines:1}),y2=layoutYForBottomRatio(0.2,hd,{...m,lines:2});
  expect(y1).not.toBeCloseTo(y2,3);
  expect(bottomRatioForLayoutY(y2,hd,{...m,lines:2})).toBeCloseTo(0.2,6);
  const clips=[caption('a',0,'一行',y1,a),caption('b',30,'一行',y1,a),caption('c',60,'一行目\n二行目',y2,a)];
  expect(skippedOf(docOf(clips))).toEqual([]);
});
it('accepts a deliberate per-line-count rule even when no edge lines up (2 or more captions agree in each group)',()=>{
  const clips=[...['a','b','c'].map((id,n)=>caption(id,n*30,'一行',0)),caption('d',90,'一行目\n二行目',0.3),caption('e',120,'一行目\n二行目',0.3)];
  expect(skippedOf(docOf(clips))).toEqual([]);
});
it('still finds a moved caption: a 1-line caption off the 1-line placement, and a lone 2-line caption whose edges match nothing',()=>{
  const clips=[...['a','b','c'].map((id,n)=>caption(id,n*30,'一行',0)),caption('moved',90,'一行',0.2),caption('lone',120,'一行目\n二行目',-0.4)];
  expect(skippedOf(docOf(clips))).toEqual(['moved:hand-adjusted','lone:hand-adjusted']);
});
it('lists the changes for a hand-adjusted caption and applies to it only when its id is chosen; components and moving captions stay refused',()=>{
  const moving=caption('moving',150,'一行',0);moving.visual!.keyframes=[{frame:r(0),value:{position:{x:0,y:0}}},{frame:r(10),value:{position:{x:0,y:0.1}}}];
  const comp={...caption('comp',180,'x',0),content:{kind:'telop',data:{text:'x'}}} as SequenceClip;
  const doc=docOf([...['a','b','c'].map((id,n)=>caption(id,n*30,'一行',0)),caption('moved',90,'一行',0.2),moving,comp]),style={color:'#ffdc00'};
  const plan=planCaptionRestyle(doc,style),moved=plan.skipped.find(s=>s.clipId==='moved')!;
  expect(moved.reason).toBe('hand-adjusted');
  expect(moved.changes?.map(c=>c.label)).toEqual(['文字色']);
  expect(plan.skipped.find(s=>s.clipId==='comp')?.changes).toBeUndefined();
  const next=applySequenceCommand(doc,{type:'restyle-captions',clipIds:['a','b','c'],includeHandAdjusted:['moved'],style});
  for(const id of ['a','b','c','moved']){const c=next.clips.find(x=>x.id===id)!;expect(c.content.kind==='telop'&&c.content.appearance?.color).toBe('#ffdc00');}
  for(const id of ['moving','comp']){
    expect(()=>applySequenceCommand(doc,{type:'restyle-captions',clipIds:['a',id],style})).toThrow(/当てられません/);
    expect(()=>applySequenceCommand(doc,{type:'restyle-captions',clipIds:['a'],includeHandAdjusted:[id],style})).toThrow(/当てられません/);
  }
  // 選んだのが手で直した字幕だけでも当てられる。
  const only=applySequenceCommand(doc,{type:'restyle-captions',clipIds:[],includeHandAdjusted:['moved'],style});
  expect(only.clips.find(c=>c.id==='moved')!.content).toMatchObject({appearance:{color:'#ffdc00'}});
});
it('picks the baseline by aligned edges across line counts, so 3 one-line + 2 two-line normal captions beat 4 moved ones',()=>{
  const clips=[...['a','b','c'].map((id,n)=>caption(id,n*30,'一行',0)),...['d','e'].map((id,n)=>caption(id,90+n*30,'一行目\n二行目',0)),
    ...['m1','m2','m3','m4'].map((id,n)=>caption(id,150+n*30,'一行',0.2))];
  expect(skippedOf(docOf(clips))).toEqual(['m1','m2','m3','m4'].map(id=>`${id}:hand-adjusted`));
});
it('skips a planned caption that became hand-adjusted before the apply unless it was explicitly included',()=>{
  const style={color:'#ffdc00'},doc=docOf(['a','b','c','d'].map((id,n)=>caption(id,n*30,'一行',0)));
  const ids=planCaptionRestyle(doc,style).targets.map(t=>t.clipId);
  expect(ids).toEqual(['a','b','c','d']);
  // 一覧を見た後に別の編集が先に入り、b だけ位置が変わった。
  const changed=applySequenceCommand(doc,{type:'update-clip',clipId:'b',patch:{visual:{layout:{...DEFAULT_MAIN_LAYOUT,position:{x:0,y:0.3}},opacity:1,keyframes:[]}}});
  const color=(d:SequenceDocument,id:string)=>{const c=d.clips.find(x=>x.id===id)!;return c.content.kind==='telop'?c.content.appearance?.color:undefined;};
  const next=applySequenceCommand(changed,{type:'restyle-captions',clipIds:ids,style});
  expect(['a','b','c','d'].map(id=>color(next,id))).toEqual(['#ffdc00',DEFAULT_TEXT_APPEARANCE.color,'#ffdc00','#ffdc00']);
  const chosen=applySequenceCommand(changed,{type:'restyle-captions',clipIds:['a','c','d'],includeHandAdjusted:['b'],style});
  expect(color(chosen,'b')).toBe('#ffdc00');
  // 全部が手で直した側に回り、明示も無ければ、何も当てずに断る。
  expect(()=>applySequenceCommand(changed,{type:'restyle-captions',clipIds:['b'],style})).toThrow(/当てられる字幕がありません/);
});
it('shows the before position of a centre-anchored 2-line caption with the line-count-aware bottom edge',()=>{
  const a:Partial<TextAppearance>={box:{width:0.85,anchor:'center'}},y=0.1,clip=caption('two',0,'一行目\n二行目',y,a);
  const edge=captionEdges(y,hd,{fontSize:64,lineHeight:1.4,padY:8,scale:1,anchor:'center',lines:2}).bottom;
  const row=planCaptionRestyle(docOf([clip]),{bottomRatio:0.5}).targets[0]!.changes.find(c=>c.label==='位置')!;
  expect(row.before).toEqual({parts:[{text:`下から ${(edge*100).toFixed(1)}%`}]});
});
