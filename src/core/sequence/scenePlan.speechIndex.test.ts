import {expect,it} from 'vitest';
import {ScenePlan,type SpeechRegion} from './scenePlan';
import {fixture} from './fixtures';
import {clipEnd,sourceTimeAt,type SequenceClip,type SequenceDocument} from './model';
import {addTime,compareTime,divideTime,multiplyTime,rational,subtractTime,timeNumber,type Rational} from './time';
import {GAP_MERGE_SECONDS} from '../ducking';

// 第1弾 ステップ19: 発話区間の生成を「音声クリップごとに全単語を走査」から「文字起こしごとの索引」へ。結果は旧実装と完全一致し、見る単語の数が減ること。
const r=(num:number,den=1):Rational=>({num,den});
/** 決定的な乱数（試験のたびに同じ文書を作る）。 */
function lcg(seed:number){let s=seed>>>0;return()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/2**32;};}
/** 旧実装（置き換え前の ScenePlan 構築子の発話区間の部分）をそのまま写した参照実装。 */
function reference(document:SequenceDocument):SpeechRegion[]{
  const enabled=new Set(document.tracks.filter(t=>t.enabled).map(t=>t.id));
  const audible=document.clips.filter(c=>c.content.kind==='audio'&&!c.content.settings.muted&&enabled.has(c.trackId));
  const regions:SpeechRegion[]=[];
  for(const clip of audible){const content=clip.content;if(content.kind!=='audio'||content.role!=='speech')continue;
    const transcript=document.transcripts.find(t=>t.assetId===content.assetId&&t.streamIndex===content.streamIndex);if(!transcript)continue;
    const sourceEnd=sourceTimeAt(clip,clipEnd(clip),document.fps);
    for(const word of transcript.words){const start=compareTime(word.start,content.sourceIn)<0?content.sourceIn:word.start,end=compareTime(word.end,sourceEnd)>0?sourceEnd:word.end;
      if(compareTime(start,end)>=0)continue;
      const map=(time:Rational)=>addTime(rational(clip.startFrame),multiplyTime(divideTime(subtractTime(time,content.sourceIn),content.rate),document.fps));
      regions.push({startFrame:map(start),endFrame:map(end)});}}
  regions.sort((a,b)=>compareTime(a.startFrame,b.startFrame));
  const merged:SpeechRegion[]=[],maxGap=multiplyTime(document.fps,rational(Math.round(GAP_MERGE_SECONDS*1000),1000));
  for(const region of regions){const last=merged.at(-1);
    if(last&&compareTime(subtractTime(region.startFrame,last.endFrame),maxGap)<=0){if(compareTime(region.endFrame,last.endFrame)>0)last.endFrame=region.endFrame;}
    else merged.push({...region});}
  return merged;
}
/** 素材 60 秒の fixture に、順不同・重なりありの単語 N 個と、素材の別々の区間を指す発話クリップ K 本（速度 1 または 2）を置く。 */
function build(seed:number,words:number,clips:number):SequenceDocument{
  const rnd=lcg(seed),base=fixture(),speech=base.clips.find(c=>c.id==='audio')!;
  const list=Array.from({length:words},(_,i)=>{const start=Math.floor(rnd()*58_000),length=50+Math.floor(rnd()*1500);
    return {id:`w${i}`,text:`語${i}`,start:r(start,1000),end:r(Math.min(start+length,59_900),1000)};});
  for(let i=list.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[list[i],list[j]]=[list[j]!,list[i]!];}
  const made:SequenceClip[]=Array.from({length:clips},(_,i)=>{const rate=i%3===2?2:1,durationFrames=90,sourceIn=r(Math.floor(rnd()*54_000),1000);
    return {...speech,id:`speech-${i}`,name:`発話${i}`,startFrame:i*100,durationFrames,clock:{offset:r(0),rate:r(1),duration:r(durationFrames)},
      content:{...speech.content,sourceIn,rate:r(rate)}} as SequenceClip;});
  const keep=base.clips.filter(c=>c.id!=='audio'&&c.id!=='telop'&&c.id!=='music');
  return {...base,clips:[...keep,...made],sequenceEndFrame:clips*100,transcripts:[{assetId:'source',streamIndex:1,words:list}]};
}
const same=(a:readonly SpeechRegion[],b:readonly SpeechRegion[])=>a.length===b.length&&a.every((x,i)=>compareTime(x.startFrame,b[i]!.startFrame)===0&&compareTime(x.endFrame,b[i]!.endFrame)===0);

it('yields exactly the regions of the full-scan implementation for shuffled, overlapping words and varied clips',()=>{
  for(const [seed,words,clips] of [[1,400,12],[2,1000,20],[3,250,7],[4,60,3]] as const){
    const document=build(seed,words,clips),plan=new ScenePlan(document),expected=reference(document);
    expect(expected.length,`seed ${seed}`).toBeGreaterThan(0);
    expect(same(plan.speechRegions,expected),`seed ${seed}: ${plan.speechRegions.length} vs ${expected.length}`).toBe(true);
  }
});
it('visits only the words near each clip instead of every word for every clip',()=>{
  const document=build(7,2000,30),plan=new ScenePlan(document);
  // 全走査なら 30 × 2000 = 60,000。索引なら各クリップが自分の 3 秒（速度 2 なら 6 秒）の区間に重なる語だけ。
  expect(plan.speechWordVisits).toBeLessThan(2000*30/5);
  expect(plan.speechWordVisits).toBeGreaterThan(0);
});
it('keeps the degenerate cases of the old scan: a clip past the words and a word straddling the clip edges',()=>{
  const base=fixture(),speech=base.clips.find(c=>c.id==='audio')!;
  const clipA={...speech,id:'late',startFrame:0,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{...speech.content,sourceIn:r(50)}} as SequenceClip;
  const clipB={...speech,id:'straddle',startFrame:60,durationFrames:30,clock:{offset:r(0),rate:r(1),duration:r(30)},content:{...speech.content,sourceIn:r(10)}} as SequenceClip;
  const document:SequenceDocument={...base,clips:[base.clips.find(c=>c.id==='video')!,clipA,clipB],sequenceEndFrame:90,
    transcripts:[{assetId:'source',streamIndex:1,words:[{id:'a',text:'跨ぐ',start:r(9),end:r(12)},{id:'b',text:'前',start:r(1),end:r(2)}]}]};
  const plan=new ScenePlan(document);
  expect(same(plan.speechRegions,reference(document))).toBe(true);
  // 「跨ぐ」は clipB（素材 10〜11 秒）の中では 10〜11 秒ぶん＝タイムライン 60〜90 コマ
  expect(plan.speechRegions).toHaveLength(1);expect(compareTime(plan.speechRegions[0]!.startFrame,r(60))).toBe(0);expect(compareTime(plan.speechRegions[0]!.endFrame,r(90))).toBe(0);
});

it('発話が重複・入れ子・順不同でも、全コマでダッキングのカーソルと通常評価が一致する', () => {
  for (let seed = 0; seed < 64; seed++) {
    const rnd = lcg(seed), document = fixture();
    document.fps = seed % 2 ? rational(30000, 1001) : rational(30);
    document.ducking = {enabled:true, strength:(['weak','mid','strong'] as const)[seed % 3]!};
    document.clips = document.clips.filter(clip => clip.content.kind !== 'telop');
    const music = document.clips.find(clip => clip.id === 'music')!;
    const starts = Array.from({length:4}, (_, i) => 500 + 1700 * i + Math.floor(rnd() * 70));
    const intervals = starts.flatMap(start => {
      const inside = start + 20 + Math.floor(rnd() * 200);
      const end = start + 600 + Math.floor(rnd() * 450);
      return [[start,end], [inside,inside+50], [start,end-100], [start,end], [end-70,start+1200]] as const;
    });
    const words = intervals.map(([start,end], i) => ({id:`word-${i}`,text:'発話',start:rational(start,1000),end:rational(end,1000)}));
    for (let i = words.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [words[i], words[j]] = [words[j]!, words[i]!];
    }
    document.transcripts = [{assetId:'source', streamIndex:1, words}];
    const plan = new ScenePlan(document);
    expect(plan.speechRegions).toEqual(starts.map(start => ({
      startFrame:multiplyTime(rational(start,1000),document.fps),
      endFrame:multiplyTime(rational(start+1200,1000),document.fps),
    })));

    const cursor = plan.duckFactorCursor(music);
    const frames = Array.from({length:document.sequenceEndFrame}, (_, frame) => frame);
    expect(frames.map(cursor), `seed ${seed}`).toEqual(frames.map(frame => plan.duckFactor(music,frame)));

    // 両レートで最初の種は、音声書き出しと同じ順序・式で 48 kHz の全標本も照合する。
    if (seed < 2) {
      const sampleCursor = plan.duckFactorCursor(music), fps = timeNumber(document.fps);
      const samples = Math.ceil(document.sequenceEndFrame / fps * 48000);
      let differingSample = -1;
      for (let sample = 0; sample < samples; sample++) {
        const frame = sample / 48000 * fps;
        if (!Object.is(sampleCursor(frame),plan.duckFactor(music,frame))) { differingSample = sample; break; }
      }
      expect(differingSample, `seed ${seed}`).toBe(-1);
    }
  }
});
