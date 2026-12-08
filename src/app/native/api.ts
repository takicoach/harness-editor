import type { SequenceDocument, SequenceAsset } from '../../core/sequence/model';
import type { SequenceCommand } from '../../core/sequence/commands';
import type { SequenceSessionState } from '../../server/sequence/service';
import type {TransferProgress} from '../components/TaskProgress';
import {imageUploadPrefix} from '../../shared/imageUploadFrame';
import type {ImportBatchView,ImportPlacement} from '../../shared/importBatches';
import type {ProjectDocument} from '../../shared/projectDocuments';
import type { EmptySequenceChoice } from '../../shared/emptySequenceFormat';

/** signal が止まったら送信を中断する（取り込みの束の取り消し）。断られた理由の code（IMPORT_CLOSED など）も返す。 */
function uploadWithProgress<T>(url:string,file:Blob,onProgress:(progress:TransferProgress)=>void,signal?:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(new NativeApiError('取り込みを中止しました。',0));
    const xhr=new XMLHttpRequest(),abort=()=>xhr.abort(),settle=()=>signal?.removeEventListener('abort',abort);
    signal?.addEventListener('abort',abort,{once:true});xhr.open('POST',url);xhr.responseType='json';
    xhr.upload.onprogress=event=>onProgress({phase:'uploading',loaded:event.loaded,...(event.lengthComputable?{total:event.total}:{})});
    xhr.upload.onload=()=>onProgress({phase:'preparing'});
    xhr.onerror=()=>{settle();reject(new NativeApiError('接続が切れました。取り込み結果を確認してから再試行してください。',0));};
    xhr.onabort=()=>{settle();reject(new NativeApiError('取り込みを中止しました。',0));};
    xhr.onload=()=>{settle();const result=xhr.response;if(xhr.status>=200&&xhr.status<300&&result)resolve(result);else reject(new NativeApiError(result?.error??'素材を取り込めません',xhr.status,typeof result?.code==='string'?result.code:undefined));};
    onProgress({phase:'uploading',loaded:0,total:file.size});xhr.send(file);
  });
}

export function nativeCommandErrorMessage(error:unknown):string {
  if(error&&typeof error==='object'&&'code' in error&&error.code==='TIME_OVERFLOW')return '時間の設定を正確に保存できません。倍率や位置の値を調整して、もう一度操作してください。';
  return error instanceof Error?error.message:'変更を保存できませんでした。内容を確認して、もう一度入力してください。';
}
export class NativeApiError extends Error { constructor(message: string, readonly status: number, readonly code?:string, readonly targets:readonly string[] = []) { super(code==='TIME_OVERFLOW'?nativeCommandErrorMessage({code}):message); } }
/** `onResponse` は応答ヘッダが届いた時点（本文の受信前）に呼ぶ。操作→描画の計測が Server-Timing を読むためで、処理は変えない。 */
export async function nativeRequest<T>(projectId: string, route: string, body?: unknown, signal?: AbortSignal, params?: Record<string, string>, headers?:Record<string,string>, onResponse?:(response:Response)=>void): Promise<T> {
  const response = await fetch(`/api/sequence${route}?${new URLSearchParams({ ...params, id: projectId })}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json',...headers }, body: JSON.stringify(body) }), signal,
  });
  onResponse?.(response);
  const result = await response.json();
  if (!response.ok) throw new NativeApiError(result.error ?? '編集データを読み込めません', response.status, result.code, Array.isArray(result.targets)?result.targets.filter((id:unknown)=>typeof id==='string'):[]);
  return result as T;
}
export async function fetchSequenceStill(projectId: string, body: {sessionId:string;revision:number;frame:number;bypass:boolean},
  signal: AbortSignal): Promise<Blob> {
  const response = await fetch('/api/sequence/still?' + new URLSearchParams({id:projectId}), {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), signal,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new NativeApiError(detail.error ?? 'フレームを書き出せませんでした', response.status);
  }
  return response.blob();
}

export type NativeCommand = SequenceCommand | { type: 'undo' } | { type: 'redo' };
export type NativeSession = SequenceSessionState;
/** /command の応答。`omitDocument` を付けた要求には document の代わりに contentHash が返る（第3弾。再送の応答は全文）。 */
export type NativeCommandResponse = (NativeSession | (Omit<NativeSession, 'document'> & { document?: undefined; contentHash: string }))
  & { executionId: string; appliedRevision: number; changed: boolean; replayed: boolean };
/** Confirmed workflow milestones, not an estimate of disk bytes or time remaining. */
export async function saveNativeSequence(projectId:string,body:unknown,onProgress:(percent:number)=>void):Promise<NativeSession>{
  onProgress(30);
  const response=await fetch(`/api/sequence/save?${new URLSearchParams({id:projectId})}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  if(response.ok)onProgress(80);
  const result=await response.json();
  if(!response.ok)throw new NativeApiError(result.error??'保存できませんでした',response.status,result.code,Array.isArray(result.targets)?result.targets.filter((id:unknown)=>typeof id==='string'):[]);
  onProgress(95);
  return result as NativeSession;
}
export async function createNativeProject(name:string,source:File|string,onProgress?:(progress:TransferProgress)=>void,expectedFingerprint?:string):Promise<{id:string}> {
  const linked=typeof source==='string',query=new URLSearchParams({name,native:'1',...(linked?{path:source}:{video:source.name})});
  if(onProgress&&!linked)return uploadWithProgress(`/api/create-project?${query}`,source,onProgress);
  onProgress?.({phase:'preparing'});
  const response=await fetch(`/api/${linked?'create-project-link':'create-project'}?${query}`,{method:'POST',...(linked&&expectedFingerprint?{headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedFingerprint})}:{body:linked?undefined:source})});
  const result=await response.json();if(!response.ok)throw new NativeApiError(result.error??'動画を作成できません',response.status);return result;
}
export async function createNativeEmptyProject(name:string,format?:EmptySequenceChoice):Promise<{id:string}>{
  const response=await fetch(`/api/create-project-empty?${new URLSearchParams({name,native:'1',...format})}`,{method:'POST'});
  const result=await response.json();if(!response.ok)throw new NativeApiError(result.error??'空のプロジェクトを作成できません',response.status);return result;
}
/** Ordered manifest followed by the File objects, without reading their bytes into app memory. */
export function imageUploadBody(files:readonly File[]):Blob{
  return new Blob([imageUploadPrefix(files.map(file=>({name:file.name,size:file.size}))),...files]);
}
export async function createNativeImageProject(name:string,images:readonly File[]|readonly string[],onProgress?:(progress:TransferProgress)=>void):Promise<{id:string}>{
  const query=new URLSearchParams({name,native:'1'});
  if(images.every((image):image is string=>typeof image==='string')){
    onProgress?.({phase:'preparing'});
    const response=await fetch(`/api/create-project-image-paths?${query}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:images})});
    const result=await response.json();if(!response.ok)throw new NativeApiError(result.error??'画像から作成できません',response.status);return result;
  }
  const body=imageUploadBody(images as readonly File[]);
  if(onProgress)return uploadWithProgress(`/api/create-project-images?${query}`,body,onProgress);
  const response=await fetch(`/api/create-project-images?${query}`,{method:'POST',body});
  const result=await response.json();if(!response.ok)throw new NativeApiError(result.error??'画像から作成できません',response.status);return result;
}
/** 保存済みの文書だけを読む（編集のセッションは作らない）。 */
export async function savedNativeDocument(projectId:string):Promise<SequenceDocument|null>{return (await nativeRequest<{document:SequenceDocument|null}>(projectId,'')).document;}
/**
 * 編集のセッションを開く。新形式の文書が無い案件（移行の案内を出す）は null。
 * 以前は保存済みの文書を GET で丸ごと読んでから /session でもう一度丸ごと読んでいた（案件を開くたびに文書を 2 回受け取る）。
 * /session に missingOk を付けると、文書が無い時だけ { document: null } が返る（server/sequence/api.ts）ので、1 回で済ませる（2026-11-18）。
 */
export async function openNativeSequence(projectId: string, signal?: AbortSignal): Promise<NativeSession | null> {
  const opened = await nativeRequest<NativeSession | { document: null }>(projectId, '/session', { missingOk: true }, signal);
  return opened.document ? opened as NativeSession : null;
}
/**
 * 形式が変わる保存で、変わる前の状態が残る写しの名前（確認の窓に見せる）。まだ決まらない・聞けない・答えが遅い時は null。
 */
export async function fetchFormat3CopyName(projectId: string): Promise<string | null> {
  try {
    const result = await nativeRequest<{ name?: unknown }>(projectId, '/format3-copy-name', undefined, AbortSignal.timeout(1000));
    return typeof result.name === 'string' && /^project\.v2\.before-format3[\w.-]*\.json$/.test(result.name) ? result.name : null;
  } catch { return null; }
}
export async function uploadNativeAsset(projectId: string, file: File,onProgress?:(progress:TransferProgress)=>void,role?:'music'|'effect'): Promise<SequenceAsset> {
  const query=new URLSearchParams({id:projectId,name:file.name,...(role?{role}:{})});
  if(onProgress)return (await uploadWithProgress<{asset:SequenceAsset}>(`/api/sequence/upload?${query}`,file,onProgress)).asset;
  const response = await fetch(`/api/sequence/upload?${query}`, { method: 'POST', body: file });
  const result = await response.json();
  if (!response.ok) throw new NativeApiError(result.error ?? '素材を取り込めません', response.status);
  return result.asset;
}
/** 取り込みの束を作る。応答が届かなかった時だけ同じ要求 ID で1回再送する（サーバは同じ要求 ID の束を返す）。 */
export async function createImportBatch(projectId:string,body:{requestId:string;mode:'link'|'copy';origin:'ui'|'home';placement?:ImportPlacement;items:Array<{key:string;name:string;path?:string}>}):Promise<ImportBatchView>{
  try{return await nativeRequest<ImportBatchView>(projectId,'/imports',body);}
  catch(error){if(error instanceof NativeApiError)throw error;return nativeRequest<ImportBatchView>(projectId,'/imports',body);}
}
/** 束の1本を送る（ブラウザ版のコピー）。signal が止まったら送信を中断する（束の取り消し・案件の切り替え）。 */
export async function uploadImportItem(projectId:string,batchId:string,itemId:string,file:File,onProgress?:(progress:TransferProgress)=>void,signal?:AbortSignal):Promise<ImportBatchView>{
  const url=`/api/sequence/imports/upload?${new URLSearchParams({id:projectId,batch:batchId,item:itemId})}`;
  if(onProgress)return uploadWithProgress<ImportBatchView>(url,file,onProgress,signal);
  const response=await fetch(url,{method:'POST',body:file,...(signal?{signal}:{})});const result=await response.json();
  if(!response.ok)throw new NativeApiError(result.error??'動画を取り込めません',response.status,result.code);return result;
}
export function referenceImportItem(projectId:string,body:{batchId:string;itemId:string;path:string;expectedFingerprint?:string}):Promise<ImportBatchView>{
  return nativeRequest<ImportBatchView>(projectId,'/imports/reference',body);
}
/** 画面が送れなかった（送るのをやめた）素材を束の中で失敗にする（残りは「失敗分を除いて並べる」で並べられる）。 */
export function abandonImportItems(projectId:string,batchId:string,itemIds:readonly string[]):Promise<ImportBatchView>{
  return nativeRequest<ImportBatchView>(projectId,'/imports/abandon',{batchId,itemIds});
}
/**
 * 失敗したら1回だけやり直す（取り込みの後始末の要求。abandon が届かないと、渡せなかった素材が受け渡し待ちのまま残って判断の案内も確定も止まり、
 * 再起動すると判定済みの素材まで失敗になるため）。2回目の失敗はそのまま返す。
 */
export function retryOnce<T>(request:()=>Promise<T>):Promise<T>{return request().catch(()=>request());}
export function cancelImportBatch(projectId:string,batchId:string):Promise<ImportBatchView>{return nativeRequest<ImportBatchView>(projectId,'/imports/cancel',{batchId});}
/** 案件の取り込みの束の一覧（読み直し用。編集画面は SSE で受ける）。 */
export async function fetchImportBatches(projectId:string):Promise<ImportBatchView[]>{return (await nativeRequest<{batches:ImportBatchView[]}>(projectId,'/imports')).batches;}
const documentQuery=(projectId:string,path?:string)=>new URLSearchParams({id:projectId,...(path===undefined?{}:{path})});
async function documentError(response:Response):Promise<NativeApiError>{
  const result=await response.json().catch(()=>({})) as {error?:string};
  return new NativeApiError(result.error??'書類を扱えませんでした',response.status);
}
/** 書類を案件の「資料」へ保管する。path は資料からの相対パス。 */
export async function uploadProjectDocument(projectId:string,path:string,file:File):Promise<void>{
  const response=await fetch(`/api/project/documents?${documentQuery(projectId,path)}`,{method:'POST',body:file});
  if(!response.ok)throw await documentError(response);
}
export async function fetchProjectDocuments(projectId:string):Promise<ProjectDocument[]>{
  const response=await fetch(`/api/project/documents?${documentQuery(projectId)}`);
  if(!response.ok)throw await documentError(response);
  return ((await response.json()) as {documents:ProjectDocument[]}).documents;
}
/** 保管した書類の本文を File で受け取る（台本欄の読み込みへ渡す）。 */
export async function fetchProjectDocumentFile(projectId:string,path:string):Promise<File>{
  const response=await fetch(`/api/project/documents/file?${documentQuery(projectId,path)}`);
  if(!response.ok)throw await documentError(response);
  return new File([await response.blob()],path.split('/').pop()!);
}

