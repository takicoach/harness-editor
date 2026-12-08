/**
 * お手本 1 本の計測（取り込み → コマを選ぶ → AI か手入力 → 保存）。お手本はコピーせず、切り出したコマは案件の
 * .harness/cache/style-measure/<計測ID>/ に置き、observe・手入力・取り消し・保存で消す。残った物は MEASURE_TTL_MS で片付ける。
 */
import {createHash,randomBytes} from 'node:crypto';
import type {Stats} from 'node:fs';
import {lstat,mkdir,open,readdir,readFile,rm} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {cacheDirectory} from '../sequence/media';
import {probeStableSourceVideo} from '../scriptAlignmentApi';
import {resolveFfmpegBin,resolveFfprobeBin} from '../resolveFfmpeg';
import type {ProbedVideo} from '../createProject';
import {approvedCaptionStyleSchema,approvedFrom,CAPTION_AREAS,MAX_STYLE_FRAMES,MEASURE_ID_PATTERN,MIN_STYLE_FRAMES,OBSERVATION_EXAMPLE,STYLE_FIELDS,
  styleObservationSchema,type CaptionArea,type CropRect,type ObservedCaptionStyle,type StyleEvidence,type StyleField,type StyleSummary} from '../../shared/referenceStyle';
import {StyleMeasureError} from './errors';
import {extractCropFrame,lastVideoFrameSeconds} from './frameExtract';
import {buildObservedStyle,manualObserved} from './observe';
import {readSpeechRms,speechCandidateTimes} from './speechCandidates';
import {saveReferenceStyle} from './store';

export const MEASURE_TTL_MS=2*60*60*1000,CANDIDATE_COUNT=16,MAX_REFERENCE_SECONDS=3*60*60;
type Phase='choosing'|'waiting-ai'|'observed';
interface Frame{index:number;seconds:number;jpg:string;rgb:string;width:number;height:number}
interface Measurement{lastFrameSeconds?:number|null;
  /** 取り消しで、走っている ffmpeg を止める。running は走っている処理（取り消しはその終わりを待ってからフォルダを消す）。 */
  controller:AbortController;running?:Promise<unknown>;id:string;folder:string;area:CaptionArea;crop:CropRect;rightsConfirmedAt:string;round:number;touchedAt:number;phase:Phase;frames:Frame[];busy:boolean;
  source:{path:string;fileName:string;durationSeconds:number;sha256:string;width:number;height:number;identity:FileIdentity};observed?:ObservedCaptionStyle;evidence?:StyleEvidence}
export interface MeasureView{measureId:string;phase:Phase;area:CaptionArea;source:{fileName:string;durationSeconds:number};
  frames:Array<{index:number;seconds:number;width:number;height:number}>;observed?:ObservedCaptionStyle;notApplied?:StyleEvidence['notApplied'];
  /** 測れなかった欄と、その短い理由（確かめの画面に出す）。 */
  unreadableReasons?:Partial<Record<StyleField,string>>}
export interface MeasureDeps{ffmpeg():string;probe(path:string,signal:AbortSignal):Promise<ProbedVideo>;now():number;
  /** 試験で途中の失敗を起こすための差し替え口。既定は extractCropFrame。 */
  extractFrame?:typeof extractCropFrame;
  /** 映像の最後のコマの時刻。既定は ffprobe で終わりのパケットを読む。null なら候補を絞らない。 */
  lastFrame?(path:string,durationSeconds:number,signal:AbortSignal):Promise<number|null>}
const defaultLastFrame=(path:string,durationSeconds:number,signal:AbortSignal)=>{const r=resolveFfprobeBin();return r.ok?lastVideoFrameSeconds(r.bin,path,durationSeconds,signal):Promise.resolve(null);};
const defaultDeps:MeasureDeps={ffmpeg:()=>{const r=resolveFfmpegBin();if(!r.ok)throw new StyleMeasureError('FFMPEG_MISSING','動画を読む部品（ffmpeg）が見つかりません');return r.bin;},
  probe:(path,signal)=>probeStableSourceVideo(path,signal),now:()=>Date.now()};
/** 継承した名前（toString など）を字幕のあたりとして通さない。 */
export const isCaptionArea=(value:unknown):value is CaptionArea=>typeof value==='string'&&Object.hasOwn(CAPTION_AREAS,value);
async function sha256Of(path:string,signal:AbortSignal):Promise<string>{
  const hash=createHash('sha256'),file=await open(path,'r');
  try{for await(const chunk of file.createReadStream({autoClose:false})){signal.throwIfAborted();hash.update(chunk as Buffer);}}finally{await file.close();}
  return hash.digest('hex');
}
const unreadableReasons=(evidence:StyleEvidence|undefined)=>Object.fromEntries((evidence?.unreadable??[]).map(field=>[field,evidence?.unreadableReasons?.[field]??'読めなかった'])) as Partial<Record<StyleField,string>>;
/** 確かめた時のファイルの目印。変わっていなければ中身を読み直さない。 */
interface FileIdentity{size:number;mtimeMs:number;ino:number;dev:number}
const identityOf=(info:Stats):FileIdentity=>({size:info.size,mtimeMs:info.mtimeMs,ino:info.ino,dev:info.dev});
const sameIdentity=(a:FileIdentity,b:FileIdentity)=>a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ino===b.ino&&a.dev===b.dev;
const SOURCE_CHANGED_AFTER='お手本の動画が、確かめた後に変わりました。安全のため、この読み取りはやめました。もう一度「お手本から作る」で動画を選んでください';
const view=(m:Measurement):MeasureView=>({measureId:m.id,phase:m.phase,area:m.area,source:{fileName:m.source.fileName,durationSeconds:m.source.durationSeconds},
  frames:m.frames.map(({index,seconds,width,height})=>({index,seconds,width,height})),
  ...(m.observed?{observed:m.observed,notApplied:m.evidence?.notApplied??[],...(m.evidence?.unreadable.length?{unreadableReasons:unreadableReasons(m.evidence)}:{})}:{})});
/** 案件の作業用フォルダ。リンクや別の物になっている時は、利用者に分かる言葉で断る（そのままだと素の 500 になる）。 */
async function measureBase(projectDir:string):Promise<string>{
  try{return await cacheDirectory(projectDir,'style-measure');}
  catch(error){
    if((error as NodeJS.ErrnoException)?.code)throw error;
    throw new StyleMeasureError('CACHE_LINKED','この案件の作業用フォルダ（.harness/cache）が、別の場所へのリンクになっています。安全のため、ここにはコマを置きません。リンクをやめて普通のフォルダにしてから、もう一度試してください');
  }
}
/** リンクをたどらずに、実在のフォルダだけを 1 段ずつ確かめる。 */
async function realFolder(path:string):Promise<boolean>{const info=await lstat(path).catch(()=>null);return !!info&&!info.isSymbolicLink()&&info.isDirectory();}

export class StyleMeasurements{
  private readonly items=new Map<string,Measurement>();
  private readonly rootSweeps=new Map<string,Promise<void>>();
  constructor(private readonly deps:MeasureDeps=defaultDeps){}
  async start(input:{projectDir:string;path:string;expectedSha256:string;rightsConfirmed:boolean;area:CaptionArea},signal:AbortSignal):Promise<MeasureView>{
    if(input.rightsConfirmed!==true)throw new StyleMeasureError('RIGHTS_REQUIRED','「自分の動画か、使う許可をもらっている動画」に印を付けてください');
    if(!isCaptionArea(input.area))throw new StyleMeasureError('AREA','字幕のあたりの指定が不正です');
    await this.sweep(input.projectDir);
    const info=await lstat(input.path).catch(()=>null);
    if(!info?.isFile())throw new StyleMeasureError('SOURCE_NOT_FOUND','お手本の動画が見つかりません');
    if(await sha256Of(input.path,signal)!==input.expectedSha256.toLowerCase())throw new StyleMeasureError('SOURCE_CHANGED','選んだ動画の中身が、確かめた時と違います。もう一度選んでください');
    // 読んでいる間に差し替わった時は、次の確かめで目印が合わずに中身を読み直す（目印は読む前に取った物）。
    const probed=await this.deps.probe(input.path,signal);
    if(probed.durationSeconds>MAX_REFERENCE_SECONDS)throw new StyleMeasureError('SOURCE_TOO_LONG','3 時間までの動画を選んでください');
    const id=randomBytes(16).toString('hex'),folder=join(await measureBase(input.projectDir),id);
    await mkdir(folder);
    const m:Measurement={controller:new AbortController(),id,folder,area:input.area,crop:CAPTION_AREAS[input.area],rightsConfirmedAt:new Date(this.deps.now()).toISOString(),round:0,touchedAt:this.deps.now(),
      phase:'choosing',frames:[],busy:true,source:{path:input.path,fileName:basename(input.path),durationSeconds:Math.round(probed.durationSeconds*1000)/1000,sha256:input.expectedSha256.toLowerCase(),width:probed.width,height:probed.height,identity:identityOf(info)}};
    this.items.set(id,m);
    const linked=AbortSignal.any([signal,m.controller.signal]);
    try{
      await this.track(m,(async()=>{
        await this.extract(m,linked);
        // 切り出している間に差し替わった時は、確かめた中身と違う絵を使わない（入れ替えと同じ扱い）。
        if(!await this.sourceUnchanged(m,linked))throw new StyleMeasureError('SOURCE_CHANGED',SOURCE_CHANGED_AFTER);
      })());
    }catch(error){await this.drop(id);throw error;}
    m.busy=false;return view(m);
  }
  private async extract(m:Measurement,signal:AbortSignal):Promise<void>{
    for(const f of m.frames){await rm(f.jpg,{force:true});await rm(f.rgb,{force:true});}
    m.frames=[];
    const ffmpeg=this.deps.ffmpeg();
    // 最後のコマより後の時刻は切り出す前に外す（短い動画の端・音だけ長い動画）。一度読んだら同じ計測では読み直さない。
    if(m.lastFrameSeconds===undefined)m.lastFrameSeconds=await (this.deps.lastFrame??defaultLastFrame)(m.source.path,m.source.durationSeconds,signal);
    const last=m.lastFrameSeconds;
    // 入れ物の長さ（音が長い MKV・WebM では映像より長い）ではなく、映像の最後のコマまでに候補を散らす。絞り込みは念のための守り。
    const span=last==null?m.source.durationSeconds:Math.min(m.source.durationSeconds,last+1e-3);
    const times=speechCandidateTimes(await readSpeechRms(ffmpeg,m.source.path,signal),span,CANDIDATE_COUNT,m.round).filter(t=>last==null||t<=last+1e-3);
    for(const [index,seconds] of times.entries()){
      const jpg=join(m.folder,`f${index}.jpg`),rgb=join(m.folder,`f${index}.rgb`);
      try{m.frames.push({index,seconds,jpg,rgb,...await (this.deps.extractFrame??extractCropFrame)(ffmpeg,m.source.path,seconds,m.crop,{jpg,rgb},signal)});}
      catch(error){
        // 最後のコマより後の時刻（短い動画の端）はその候補だけ飛ばす。ほかの失敗は全体を止める。
        if(!(error instanceof StyleMeasureError&&error.code==='FRAME_EMPTY'))throw error;
        await Promise.all([rm(jpg,{force:true}),rm(rgb,{force:true})]);
      }
    }
    if(m.frames.length<MIN_STYLE_FRAMES)
      throw new StyleMeasureError('TOO_FEW_FRAMES',`この動画からはコマを ${MIN_STYLE_FRAMES} 枚以上切り出せませんでした。もう少し長い動画を選んでください`);
  }
  /** 途中で失敗したら、半端なコマを残さない（画面は「選び直す」か「やめる」を出す）。 */
  async reshuffle(id:string,signal:AbortSignal):Promise<MeasureView>{
    const m=this.get(id,['choosing']);
    signal=AbortSignal.any([signal,m.controller.signal]);
    return this.exclusive(m,async()=>{
      // 同じパスの別の動画を、最初に確かめた権利・中身・長さ・大きさのまま読まない。
      if(!await this.sourceUnchanged(m,signal)){await this.drop(id);throw new StyleMeasureError('SOURCE_CHANGED',SOURCE_CHANGED_AFTER);}
      m.round++;
      try{
        await this.extract(m,signal);
        if(!await this.sourceUnchanged(m,signal))throw new StyleMeasureError('SOURCE_CHANGED',SOURCE_CHANGED_AFTER);
      }
      catch(error){
        if(error instanceof StyleMeasureError&&error.code==='SOURCE_CHANGED'){await this.drop(id);throw error;}
        m.frames=[];await Promise.all((await readdir(m.folder).catch(()=>[] as string[])).map(name=>rm(join(m.folder,name),{recursive:true,force:true})));throw error;
      }
      return view(m);
    });
  }
  /** 選ばなかったコマはここで消してから返す（AI に渡る範囲を選んだ物だけにする）。 */
  async select(id:string,indices:number[]):Promise<MeasureView>{
    const m=this.get(id,['choosing']),chosen=new Set(indices);
    return this.exclusive(m,async()=>{
    if(chosen.size<MIN_STYLE_FRAMES||chosen.size>MAX_STYLE_FRAMES)throw new StyleMeasureError('FRAME_COUNT',`コマは ${MIN_STYLE_FRAMES}〜${MAX_STYLE_FRAMES} 枚選んでください`);
    if([...chosen].some(index=>!m.frames.some(f=>f.index===index)))throw new StyleMeasureError('UNKNOWN_FRAME','選んだコマが見つかりません');
    const dropped=m.frames.filter(f=>!chosen.has(f.index));
    m.frames=m.frames.filter(f=>chosen.has(f.index));m.phase='waiting-ai';
    await Promise.all(dropped.flatMap(f=>[rm(f.jpg,{force:true}),rm(f.rgb,{force:true})]));
    return view(m);
    });
  }
  frames(id:string){
    const m=this.get(id,['waiting-ai']);
    return {measureId:id,crop:m.crop,frames:m.frames.map(f=>({index:f.index,seconds:f.seconds,path:f.jpg,width:f.width,height:f.height})),schema:OBSERVATION_EXAMPLE,
      notes:'textBox・glyphHeight・太さ・余白はその画像の px で返す。値は画面の高さに直さない（サーバーが直す）。読めない欄は unreadable に入れる。'};
  }
  async observe(id:string,input:unknown):Promise<{adopted:StyleField[];notAdopted:Array<{field:StyleField;reason:string}>}>{
    const m=this.get(id,['waiting-ai']),parsed=styleObservationSchema.safeParse(input);
    if(!parsed.success)throw new StyleMeasureError('OBSERVATION_INVALID',`返した値の形が違います: ${parsed.error.issues.slice(0,5).map(i=>`${i.path.join('.')} ${i.message}`).join(' / ')}`,
      'harness-editor style frames の schema の形に直して、もう一度 style observe を実行してください');
    return this.exclusive(m,async()=>{
    const frames=await Promise.all(m.frames.map(async f=>({index:f.index,seconds:f.seconds,width:f.width,height:f.height,image:{width:f.width,height:f.height,data:new Uint8Array(await readFile(f.rgb))}})));
    const result=buildObservedStyle(parsed.data,frames,m.crop,m.area);
    m.observed=result.observed;m.evidence=result.evidence;m.phase='observed';await this.clearFrames(m);
    return {adopted:STYLE_FIELDS.filter(f=>result.observed[f]?.adopt),notAdopted:STYLE_FIELDS.filter(f=>result.observed[f]&&!result.observed[f]!.adopt).map(f=>({field:f,reason:result.observed[f]!.reason}))};
    });
  }
  async manual(id:string,values:unknown):Promise<MeasureView>{
    const m=this.get(id,['choosing','waiting-ai']),parsed=approvedCaptionStyleSchema.safeParse(values);
    if(!parsed.success)throw new StyleMeasureError('MANUAL_INVALID','入れた値に正しくない物があります');
    return this.exclusive(m,async()=>{const result=manualObserved(parsed.data,m.area);m.observed=result.observed;m.evidence=result.evidence;m.phase='observed';await this.clearFrames(m);return view(m);});
  }
  status(id:string):MeasureView{return view(this.get(id));}
  frameFile(id:string,index:number):string{
    const frame=this.get(id,['choosing','waiting-ai']).frames.find(f=>f.index===index);
    if(!frame)throw new StyleMeasureError('FRAME_NOT_FOUND','このコマはありません');return frame.jpg;
  }
  async save(root:string,id:string,name:string,fields:StyleField[]):Promise<StyleSummary>{
    const m=this.get(id,['observed']);
    let approved;
    try{approved=approvedFrom(m.observed!,fields);}catch{throw new StyleMeasureError('STYLE_FIELDS','当てる欄を 1 つ以上選んでください（測れた欄だけ選べます）');}
    return this.exclusive(m,async()=>{
      const saved=await saveReferenceStyle(root,{name,rightsConfirmedAt:m.rightsConfirmedAt,source:{fileName:m.source.fileName,durationSeconds:m.source.durationSeconds,sha256:m.source.sha256},
        observed:m.observed!,approved,evidence:m.evidence!});
      await this.drop(id);return saved;
    });
  }
  /** 走っている切り出しを止め、終わるのを待ってから消す（書きかけのコマを残さない）。 */
  async cancel(id:string):Promise<void>{const m=this.get(id);m.controller.abort();await m.running;await this.drop(id);}
  /** 同じ計測への操作を 1 つずつにする（コマの入れ替え中に選ぶ・読む等で、古いコマや途中のコマを使わない）。取り消しは待たずに受ける。 */
  private async exclusive<T>(m:Measurement,run:()=>Promise<T>):Promise<T>{
    if(m.busy)throw new StyleMeasureError('MEASURE_BUSY','前の操作がまだ処理中です。終わってからもう一度試してください','数秒待ってから同じ命令をもう一度実行してください');
    m.busy=true;
    try{return await this.track(m,run());}finally{m.busy=false;}
  }
  /** 目印（大きさ・更新時刻・ファイル番号）が同じならそのまま。違えば中身の指紋を取り直し、同じ中身なら目印を更新する。 */
  private async sourceUnchanged(m:Measurement,signal:AbortSignal):Promise<boolean>{
    const info=await lstat(m.source.path).catch(()=>null);
    if(!info?.isFile())return false;
    const now=identityOf(info);
    if(sameIdentity(now,m.source.identity))return true;
    if(await sha256Of(m.source.path,signal).catch(error=>{if(signal.aborted)throw error;return '';})!==m.source.sha256)return false;
    m.source.identity=now;return true;
  }
  private async track<T>(m:Measurement,task:Promise<T>):Promise<T>{
    const settled=task.then(()=>undefined,()=>undefined);m.running=settled;
    try{return await task;}finally{if(m.running===settled)m.running=undefined;}
  }
  private async drop(id:string){const m=this.items.get(id);this.items.delete(id);if(m)await rm(m.folder,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
  private async clearFrames(m:Measurement){await rm(m.folder,{recursive:true,force:true});m.frames=[];}
  private async sweep(projectDir:string){
    const now=this.deps.now();
    for(const [id,m] of this.items)if(now-m.touchedAt>MEASURE_TTL_MS)await this.drop(id);
    // cacheDirectory が各段のリンク・別の物を断る（リンク先の古い物を消さない）。
    await this.sweepFolder(await measureBase(projectDir),now);
  }
  private async sweepFolder(base:string,now:number){
    for(const name of await readdir(base).catch(()=>[] as string[])){
      if(this.items.has(name))continue;
      const path=join(base,name),info=await lstat(path).catch(()=>null);
      if(info&&now-info.mtimeMs>MEASURE_TTL_MS)await rm(path,{recursive:true,force:true});
    }
  }
  /**
   * サーバーの起動（と最初のスタイルの要求）で、保存先の全案件に残った古いコマを片付ける。次の計測を待たない。
   * 案件フォルダ・.harness・cache・style-measure のどれかがリンクなら、その先は見ない。
   */
  async sweepRoot(root:string):Promise<void>{
    const now=this.deps.now();
    const entries=await readdir(root,{withFileTypes:true}).catch(()=>[]);
    for(const entry of entries){
      if(entry.name.startsWith('.')||!entry.isDirectory())continue;
      let path=join(root,entry.name),ok=true;
      for(const segment of ['.harness','cache','style-measure']){path=join(path,segment);if(!await realFolder(path)){ok=false;break;}}
      if(ok)await this.sweepFolder(path,now).catch(()=>undefined);
    }
  }
  /** 保存先ごとに 1 回だけ。失敗しても要求は止めない。 */
  sweepRootOnce(root:string):Promise<void>{
    let running=this.rootSweeps.get(root);
    if(!running){running=this.sweepRoot(root).catch(error=>{console.warn('[sme] 古いコマの片付けに失敗しました:',error);});this.rootSweeps.set(root,running);}
    return running;
  }
  private get(id:string,phases?:Phase[]):Measurement{
    const m=MEASURE_ID_PATTERN.test(id)?this.items.get(id):undefined;
    if(!m)throw new StyleMeasureError('MEASURE_NOT_FOUND','この計測は終わったか、時間切れで片付けました','画面の「お手本から作る」からやり直してもらってください');
    if(phases&&!phases.includes(m.phase))throw new StyleMeasureError('MEASURE_PHASE',m.phase==='observed'?'読み取りは済んでいます':'まだコマが選ばれていません');
    m.touchedAt=this.deps.now();return m;
  }
}
export const styleMeasurements=new StyleMeasurements();
