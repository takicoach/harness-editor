/** AI を使わずに、分かる欄だけ手で入れる。空の欄は測っていない扱い（当てる時に今の字幕の値を残す）。 */
import {FONT_CATEGORIES,type ApprovedCaptionStyle,type FontCategory} from '../../../shared/referenceStyle';
import {fontForCategory} from '../../../core/style/captionGeometry';
export interface ManualForm{bottomPct:string;sizePct:string;color:string;outline1Color:string;outline1Pct:string;outline2Color:string;outline2Pct:string;bandColor:string;font:FontCategory|''}
export const EMPTY_MANUAL_FORM:ManualForm={bottomPct:'',sizePct:'',color:'',outline1Color:'',outline1Pct:'',outline2Color:'',outline2Pct:'',bandColor:'',font:''};
const ratio=(text:string)=>{const v=Number(text);return text.trim()&&Number.isFinite(v)?Math.round(v*1000)/100000:undefined;};
/** 入れた欄だけを値にする（空の欄は測っていない扱いで、当てる時に今の値を残す）。 */
export function manualValues(f:ManualForm):ApprovedCaptionStyle{
  const out:ApprovedCaptionStyle={};
  const bottom=ratio(f.bottomPct),size=ratio(f.sizePct);
  if(bottom!==undefined)out.bottomRatio=bottom;
  if(size!==undefined)out.glyphHeightRatio=size;
  if(f.color)out.color=f.color;
  const outlines=([[f.outline1Color,f.outline1Pct],[f.outline2Color,f.outline2Pct]] as const).filter(([c,w])=>c&&ratio(w)!==undefined).map(([c,w])=>({color:c,widthRatio:ratio(w)!}));
  if(outlines.length)out.outlines=outlines;
  if(f.bandColor)out.band={color:f.bandColor,padXRatio:0.015,padYRatio:0.008,radiusRatio:0.004};
  if(f.font)out.font={category:f.font,weight:f.font==='gothic-heavy'?900:700};
  return out;
}
/** 入れた値は呼ぶ側が持つ（確かめの途中で画面が替わっても、断られた時に入れ直さずに済む）。 */
export function ManualStyleForm({form,onChange:setForm,onSubmit,onCancel}:{form:ManualForm;onChange(form:ManualForm):void;onSubmit(values:ApprovedCaptionStyle):void;onCancel():void}){
  const field=(key:Exclude<keyof ManualForm,'font'>,label:string,type:'number'|'color-text')=>(
    <label className="style-ref-input"><span>{label}</span>
      <input aria-label={label} inputMode={type==='number'?'decimal':undefined} placeholder={type==='number'?'例 5':'例 #ffffff'} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>);
  const values=manualValues(form);
  return <div className="style-ref-manual">
    <p className="style-ref-hint">分かる欄だけ入れてください。空の欄は今の字幕のままにします。大きさと位置は、画面の高さに対する % です。色は #ffffff の形で入れます。</p>
    {field('bottomPct','位置（下からの距離 %）','number')}{field('sizePct','文字の大きさ（%）','number')}{field('color','文字色','color-text')}
    {field('outline1Color','内側の縁取りの色','color-text')}{field('outline1Pct','内側の縁取りの太さ（%）','number')}
    {field('outline2Color','外側の縁取りの色','color-text')}{field('outline2Pct','外側の縁取りの太さ（%）','number')}{field('bandColor','帯の色','color-text')}
    <label className="style-ref-input"><span>書体</span><select aria-label="書体" value={form.font} onChange={e=>setForm({...form,font:e.target.value as FontCategory|''})}>
      <option value="">今のまま</option>{FONT_CATEGORIES.map(c=><option key={c} value={c}>{fontForCategory(c).label}</option>)}</select></label>
    <div className="export-actions"><button type="button" className="export-cancel" onClick={onCancel}>やめる</button>
      <button type="button" className="export-start" disabled={!Object.keys(values).length} onClick={()=>onSubmit(values)}>この値で確かめる</button></div>
  </div>;
}
