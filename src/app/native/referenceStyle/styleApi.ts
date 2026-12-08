/** /api/styles/* の画面側の口と、AI タブへ読み取りを頼む口。 */
import {fetchJson,putJsonPost} from '../../fetchJson';
import {styleMeasureRequestText} from '../../../shared/agentPrompts';
import type {ApprovedCaptionStyle,CaptionArea,ObservedCaptionStyle,StyleEvidence,StyleField,StyleSummary} from '../../../shared/referenceStyle';
/** サーバーの MeasureView（src/server/referenceStyle/measure.ts）と同じ形。画面からサーバーの型を読み込まないため写している。 */
export interface MeasureView{measureId:string;phase:'choosing'|'waiting-ai'|'observed';area:CaptionArea;source:{fileName:string;durationSeconds:number};
  frames:Array<{index:number;seconds:number;width:number;height:number}>;observed?:ObservedCaptionStyle;notApplied?:StyleEvidence['notApplied'];
  unreadableReasons?:Partial<Record<StyleField,string>>}
const q=encodeURIComponent;
export const styleApi={
  list:async()=>(await fetchJson<{styles:StyleSummary[]}>('/api/styles')).styles,
  start:(body:{projectId:string;path:string;expectedSha256:string;rightsConfirmed:true;area:CaptionArea})=>putJsonPost<MeasureView>('/api/styles/measure/start',body),
  reshuffle:(measureId:string)=>putJsonPost<MeasureView>('/api/styles/measure/reshuffle',{measureId}),
  select:(measureId:string,indices:number[])=>putJsonPost<MeasureView>('/api/styles/measure/select',{measureId,indices}),
  status:(measureId:string)=>fetchJson<MeasureView>(`/api/styles/measure/status?measureId=${q(measureId)}`),
  manual:(measureId:string,values:ApprovedCaptionStyle)=>putJsonPost<MeasureView>('/api/styles/measure/manual',{measureId,values}),
  save:(measureId:string,name:string,fields:StyleField[])=>putJsonPost<StyleSummary>('/api/styles/measure/save',{measureId,name,fields}),
  cancel:(measureId:string)=>putJsonPost<{ok:true}>('/api/styles/measure/cancel',{measureId}),
  frameUrl:(measureId:string,index:number)=>`/api/styles/measure/frame?measureId=${q(measureId)}&index=${index}`,
};
/** AI タブへ依頼を入れる（受け箱が、AI が受け付けられる時に届ける）。 */
export function askAiToRead(projectId:string,measureId:string,frameCount:number){
  return putJsonPost('/api/ai/requests',{projectId,text:styleMeasureRequestText(measureId,frameCount),context:{frame:0,timeSec:0,selection:null},
    requestId:crypto.randomUUID(),requestCreatedAt:Date.now()});
}
