import {DEFAULT_SELECTIVE_HSL,type SelectiveHsl} from '../../core/colorHsl';
import {NumberField} from './NativeInspectorFields';

const fields=[
  ['hue','色相の中心（°）',0,359],
  ['radius','色相の幅（±°）',1,180],
  ['saturation','範囲内の彩度（%）',-100,100],
  ['lightness','範囲内の明るさ（%）',-100,100],
] as const;

export function NativeHslSettings({value,disabled,onEdit}: {
  value?: SelectiveHsl;
  disabled:boolean;
  onEdit(change:Partial<SelectiveHsl>|null):Promise<boolean>;
}) {
  return <details className="native-color-curves">
    <summary>部分の色（HSL）</summary>
    <fieldset disabled={disabled} aria-label="色相範囲の調整">
      <label className="native-check">
        <input type="checkbox" checked={!!value} onChange={event=>void onEdit(event.currentTarget.checked?DEFAULT_SELECTIVE_HSL:null)}/>
        色相で範囲を指定
      </label>
      {value&&<>
        <div className="native-hsl-hue" aria-hidden="true"><i style={{left:value.hue/3.6+'%'}} /></div>
        {fields.map(([field,label,min,max])=><NumberField key={field} label={label} value={value[field]} min={min} max={max}
          onCommit={next=>onEdit({[field]:Math.round(next)})}/>)}
      </>}
    </fieldset>
  </details>;
}
