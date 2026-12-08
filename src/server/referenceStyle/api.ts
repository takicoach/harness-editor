/** お手本の字幕スタイルの画面向けの口（/api/styles/*）。ローカルからの要求かは plugin.ts の共通の守りが先に見る。 */
import type {IncomingMessage,ServerResponse} from 'node:http';
import {readFile,realpath,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {HttpError,sendApiError,sendJson} from '../http';
import {resolveProjectDirAsync} from '../projectRoot';
import {readJsonBody} from '../readBody';
import {STYLE_FIELDS,type StyleField} from '../../shared/referenceStyle';
import {StyleMeasureError} from './errors';
import {isCaptionArea,styleMeasurements,type StyleMeasurements} from './measure';
import {listReferenceStyles,readReferenceStyle} from './store';

const GET_ROUTES=['','/show','/measure/status','/measure/frame'],POST_ROUTES=['/measure/start','/measure/reshuffle','/measure/select','/measure/manual','/measure/save','/measure/cancel'];
const text=(value:unknown)=>{if(typeof value!=='string'||!value)throw new HttpError(400,'要求の形式が不正です');return value;};
const toHttp=(error:unknown)=>error instanceof StyleMeasureError
  ?new HttpError(/NOT_FOUND$/.test(error.code)?404:error.code==='SOURCE_CHANGED'?410:['MEASURE_PHASE','MEASURE_BUSY','CACHE_LINKED','STYLE_FOLDER_LINKED'].includes(error.code)?409:400,error.message,{reason:error.code})
  :(error as NodeJS.ErrnoException)?.code==='ENOENT'?new HttpError(404,'このコマはもうありません',{reason:'FRAME_NOT_FOUND'}):error;

export async function handleReferenceStyleApi(req:IncomingMessage,res:ServerResponse,url:URL,root:string,measurements:StyleMeasurements=styleMeasurements):Promise<boolean>{
  if(url.pathname!=='/api/styles'&&!url.pathname.startsWith('/api/styles/'))return false;
  // 前回の起動で残ったコマを、次の計測を待たずに片付ける（保存先ごとに 1 回・待たない）。
  void measurements.sweepRootOnce(root);
  const controller=new AbortController();res.once('close',()=>{if(!res.writableEnded)controller.abort();});
  try{
    const route=url.pathname.slice('/api/styles'.length),post=POST_ROUTES.includes(route);
    if(!post&&!GET_ROUTES.includes(route))throw new HttpError(404,'スタイルの API が見つかりません');
    if((req.method??'GET').toUpperCase()!==(post?'POST':'GET'))throw new HttpError(405,`この操作は ${post?'POST':'GET'} のみ対応します`);
    const raw=post?await readJsonBody(req,64*1024):{};
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new HttpError(400,'要求の形式が不正です');
    const body=raw as Record<string,unknown>;
    const measureId=()=>text(post?body.measureId:url.searchParams.get('measureId'));
    switch(route){
      case '':sendJson(res,200,{styles:await listReferenceStyles(root)});break;
      case '/show':sendJson(res,200,await readReferenceStyle(root,text(url.searchParams.get('styleId'))));break;
      case '/measure/start':{
        const directory=await resolveProjectDirAsync(root,text(body.projectId)),realRoot=await realpath(root).catch(()=>resolve(root));
        const info=await stat(directory).catch(()=>null);
        if(directory===realRoot||resolve(directory)===resolve(root)||!info?.isDirectory())throw new HttpError(404,'対象のプロジェクトがありません');
        if(!isCaptionArea(body.area))throw new HttpError(400,'字幕のあたりの指定が不正です');
        sendJson(res,200,await measurements.start({projectDir:directory,path:text(body.path),expectedSha256:text(body.expectedSha256),rightsConfirmed:body.rightsConfirmed===true,area:body.area},controller.signal));break;
      }
      case '/measure/reshuffle':sendJson(res,200,await measurements.reshuffle(measureId(),controller.signal));break;
      case '/measure/select':{
        if(!Array.isArray(body.indices)||body.indices.some(i=>!Number.isSafeInteger(i)))throw new HttpError(400,'選んだコマの形式が不正です');
        sendJson(res,200,await measurements.select(measureId(),body.indices as number[]));break;
      }
      case '/measure/status':sendJson(res,200,measurements.status(measureId()));break;
      case '/measure/frame':{
        const index=url.searchParams.get('index')??'';
        if(!/^\d{1,2}$/.test(index))throw new HttpError(400,'コマの番号が不正です');
        const bytes=await readFile(measurements.frameFile(measureId(),Number(index)));
        res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'no-store','Content-Length':bytes.length});res.end(bytes);break;
      }
      case '/measure/manual':sendJson(res,200,await measurements.manual(measureId(),body.values));break;
      case '/measure/save':{
        if(!Array.isArray(body.fields)||body.fields.some(f=>!(STYLE_FIELDS as readonly unknown[]).includes(f)))throw new HttpError(400,'当てる欄の指定が不正です');
        sendJson(res,200,await measurements.save(root,measureId(),text(body.name),body.fields as StyleField[]));break;
      }
      case '/measure/cancel':await measurements.cancel(measureId());sendJson(res,200,{ok:true});break;
    }
  }catch(error){sendApiError(res,toHttp(error));}
  return true;
}
