/** スタイルの置き場（案件置き場の .harness/styles/<id>/。案件をまたいで使う）。パスは画面や AI から受け取らず、ここで決める。 */
import {createHash,randomBytes} from 'node:crypto';
import {lstat,mkdir,readdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {watchedFs} from '../sequence/fsWatch';
import {approvedCaptionStyleSchema,STYLE_ID_PATTERN,STYLE_SCHEMA_VERSION,type ApprovedCaptionStyle,type ObservedCaptionStyle,type StyleEvidence,
  type StyleFile,type StyleManifest,type StyleSummary} from '../../shared/referenceStyle';
import {StyleMeasureError} from './errors';

const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const missing=(error:unknown)=>{if((error as NodeJS.ErrnoException)?.code==='ENOENT')return null;throw error;};
const broken=()=>new StyleMeasureError('STYLE_BROKEN','このスタイルのファイルが壊れているか、書き換えられています','お手本からもう一度作ってください');
function parseJson<T>(text:string):T{try{return JSON.parse(text) as T;}catch{throw broken();}}
async function stylesFolder(root:string,create:boolean):Promise<string>{
  let current=root;
  for(const part of ['.harness','styles']){
    current=join(current,part);const path=current;
    const info=await watchedFs('lstat',path,()=>lstat(path)).catch(missing);
    if(info&&(info.isSymbolicLink()||!info.isDirectory()))throw new StyleMeasureError('STYLE_FOLDER_LINKED','スタイルの保存先がリンクか別の物になっています。リンクを外してから使ってください');
    if(!info){if(!create)return path;await mkdir(path).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='EEXIST')throw error;});}
  }
  return current;
}
export function newStyleId(now=new Date()):string{
  const day=`${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}`;
  return `s-${day}-${randomBytes(3).toString('hex')}`;
}
export interface SaveStyleInput{name:string;rightsConfirmedAt:string;source:StyleManifest['source'];observed:ObservedCaptionStyle;approved:ApprovedCaptionStyle;evidence:StyleEvidence;now?:Date}
export async function saveReferenceStyle(root:string,input:SaveStyleInput):Promise<StyleSummary>{
  const name=input.name.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,40);
  if(!name)throw new StyleMeasureError('STYLE_NAME','スタイルの名前を入れてください');
  const approved=approvedCaptionStyleSchema.parse(input.approved),base=await stylesFolder(root,true),id=newStyleId(input.now);
  const style=JSON.stringify({schemaVersion:STYLE_SCHEMA_VERSION,observed:input.observed,approved} satisfies StyleFile,null,2);
  const evidence=JSON.stringify(input.evidence,null,2),createdAt=(input.now??new Date()).toISOString();
  const manifest:StyleManifest={schemaVersion:STYLE_SCHEMA_VERSION,id,name,createdAt,rightsConfirmedAt:input.rightsConfirmedAt,
    source:{fileName:input.source.fileName,durationSeconds:input.source.durationSeconds,sha256:input.source.sha256},files:{'style.json':sha(style),'evidence.json':sha(evidence)}};
  const temporary=join(base,`.${id}.tmp`);
  await mkdir(temporary);
  try{
    await writeFile(join(temporary,'style.json'),style,{flag:'wx'});
    await writeFile(join(temporary,'evidence.json'),evidence,{flag:'wx'});
    await writeFile(join(temporary,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
    await rename(temporary,join(base,id));
  }catch(error){
    // 書きかけの隠しフォルダを残さない（片付けの失敗は元の失敗を隠さない）。
    await rm(temporary,{recursive:true,force:true}).catch(()=>undefined);
    throw error;
  }
  return {id,name,createdAt,approved};
}
export async function readReferenceStyle(root:string,id:string):Promise<{manifest:StyleManifest;style:StyleFile;evidence:StyleEvidence}>{
  if(!STYLE_ID_PATTERN.test(id))throw new StyleMeasureError('STYLE_ID','スタイルの ID が不正です','harness-editor style list の id を使ってください');
  const dir=join(await stylesFolder(root,false),id),info=await lstat(dir).catch(missing);
  if(!info||info.isSymbolicLink()||!info.isDirectory())throw new StyleMeasureError('STYLE_NOT_FOUND','このスタイルは見つかりません','harness-editor style list で ID を確かめてください');
  const read=async(name:string)=>{const path=join(dir,name),file=await lstat(path).catch(missing);
    if(!file?.isFile())throw broken();
    return watchedFs('readFile',path,()=>readFile(path,'utf8'));};
  const manifest=parseJson<StyleManifest>(await read('manifest.json')),styleText=await read('style.json'),evidenceText=await read('evidence.json');
  if(manifest?.schemaVersion!==STYLE_SCHEMA_VERSION||manifest.id!==id||manifest.files?.['style.json']!==sha(styleText)||manifest.files?.['evidence.json']!==sha(evidenceText))
    throw broken();
  const style=parseJson<StyleFile>(styleText);
  if(!approvedCaptionStyleSchema.safeParse(style?.approved).success)throw broken();
  return {manifest,style,evidence:parseJson<StyleEvidence>(evidenceText)};
}
export async function listReferenceStyles(root:string):Promise<StyleSummary[]>{
  const base=await stylesFolder(root,false),names=await readdir(base).catch(error=>missing(error)??[] as string[]),out:StyleSummary[]=[];
  for(const id of names.filter(name=>STYLE_ID_PATTERN.test(name)).sort().reverse()){
    try{const {manifest,style}=await readReferenceStyle(root,id);out.push({id,name:manifest.name,createdAt:manifest.createdAt,approved:style.approved});}
    catch{/* 壊れた物・書き換えられた物は一覧に出さない */}
  }
  return out;
}
