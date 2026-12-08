/** harness-editor style の命令が使う口（CliContext.style）。 */
import {StyleMeasureError} from './errors';
import {styleMeasurements,type StyleMeasurements} from './measure';
import {listReferenceStyles,readReferenceStyle} from './store';
export interface ReferenceStyleCli{frames(measureId:string):unknown;observe(measureId:string,observation:unknown):Promise<unknown>;list():Promise<unknown>;show(styleId:string):Promise<unknown>}
export function createReferenceStyleCli(root:()=>string,measurements:StyleMeasurements=styleMeasurements):ReferenceStyleCli{
  return {frames:id=>measurements.frames(id),observe:(id,observation)=>measurements.observe(id,observation),
    list:async()=>({styles:await listReferenceStyles(root())}),
    show:async styleId=>{const {manifest,style}=await readReferenceStyle(root(),styleId);
      return {id:styleId,name:manifest.name,approved:style.approved,how:'harness-editor video apply の restyle-captions の style に approved をそのまま渡す'};}};
}
export function styleToolError(error:unknown):{code:string;message:string;recovery?:string}{
  if(error instanceof StyleMeasureError)return {code:error.code,message:error.message,...(error.recovery?{recovery:error.recovery}:{})};
  return {code:'FAILED',message:error instanceof Error?error.message:String(error)};
}
