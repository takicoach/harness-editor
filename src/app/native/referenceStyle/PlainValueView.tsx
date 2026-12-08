import type {PlainValue} from '../../../core/style/plainWords';
/** 色の見本＋名前・太さの言葉を主に、数値（#rrggbb・px）は控えめな添え書きで出す。 */
export function PlainValueView({value}:{value:PlainValue}){
  return <span className="style-ref-value">
    {value.parts.map((part,i)=><span key={i} className="style-ref-part">{i>0&&<span aria-hidden="true">/ </span>}
      {part.swatch&&<span className="style-ref-swatch" style={{background:part.swatch}} aria-hidden="true"/>}<span>{part.text}</span></span>)}
    {value.detail&&<span className="style-ref-detail">{value.detail}</span>}
  </span>;
}
