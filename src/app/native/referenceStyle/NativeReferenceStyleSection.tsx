import {useState} from 'react';
import type {SequenceCommand} from '../../../core/sequence/commands';
import type {SequenceDocument} from '../../../core/sequence/model';
import {ReferenceStyleImportDialog} from './ReferenceStyleImportDialog';
import {RestyleDialog} from './RestyleDialog';
import '../native-style-ref.css';
/** 調整タブ「案件全体」の入口。作る（お手本 → 保存）と、当てる（保存 → この案件）。 */
export function NativeReferenceStyleSection({projectId,document,disabled,onApply,onNotice}:{projectId:string;document:SequenceDocument;disabled:boolean;onApply(command:SequenceCommand):Promise<boolean>;onNotice(message:string):void}){
  const [open,setOpen]=useState<'import'|'apply'|null>(null);
  return <section className="style-ref-section" data-setting="project-reference-style">
    <h4>お手本のスタイル</h4>
    <p className="style-ref-hint">好きな動画の字幕の見た目を読み取って、この案件の字幕にそろえます。</p>
    <div className="style-ref-buttons">
      <button type="button" disabled={disabled} onClick={()=>setOpen('import')}>お手本から字幕のスタイルを作る</button>
      <button type="button" disabled={disabled} onClick={()=>setOpen('apply')}>保存したスタイルを当てる</button>
    </div>
    {open==='import'&&<ReferenceStyleImportDialog projectId={projectId} onClose={()=>setOpen(null)} onSaved={style=>{setOpen(null);onNotice(`「${style.name}」を保存しました。「保存したスタイルを当てる」から使えます。`);}}/>}
    {open==='apply'&&<RestyleDialog document={document} onApply={onApply} onClose={()=>setOpen(null)}/>}
  </section>;
}
