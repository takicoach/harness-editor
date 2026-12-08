import { useEffect, useState } from 'react';
import { Icon } from '../../Icon';
import { THUMBNAIL_MAX_PAGES } from '../../../core/thumbnail/model';
import { THUMBNAIL_AI_CUTOUT_LABEL, THUMBNAIL_AI_CUTOUTS, type ThumbnailAiCutout, type ThumbnailAiKind } from '../../../shared/thumbnailAi';
import { DELIVERY_TEXT } from '../../../shared/instructionDelivery';
import type { ThumbnailEditor } from './useThumbnailEditor';
import type { ThumbnailAi } from './useThumbnailAi';
import { ThumbnailReferences } from './ThumbnailReferences';
import type { ThumbnailReferences as References } from './useThumbnailReferences';

/**
 * 右の列（つまみの上）の「AI に頼む」。依頼はサーバーの受け箱に入り、AI が受け付けられる時に送信まで届く（設計 3.3。待っている理由は状態に出る）。
 * 状態の照会（ai）と欄の開閉は親が持ち、つまみを畳んでも続く。
 */
export function ThumbnailAiPanel({ editor, ai, references, open, onOpenChange, onOpenAi }: { editor: ThumbnailEditor; ai: ThumbnailAi; references: References; open: boolean; onOpenChange(open: boolean): void; onOpenAi(): void }) {
  const pages = editor.document.pages, setOpen = onOpenChange;
  const [kind, setKind] = useState<ThumbnailAiKind>('new'), [cutout, setCutout] = useState<ThumbnailAiCutout>('auto');
  const [note, setNote] = useState(''), [replace, setReplace] = useState('');
  // サーバが「この Mac では切り抜けない」と返したら「あり」を止める（分からない間は止めない。サーバも断る）。
  const blocked = ai.latest?.cutout?.available === false ? ai.latest.cutout.message ?? 'この Mac では切り抜けません' : null;
  useEffect(() => { if (blocked && cutout === 'yes') setCutout('auto'); }, [blocked, cutout]);
  const full = pages.length >= THUMBNAIL_MAX_PAGES, needsReplace = kind === 'new' && full, ready = !needsReplace || pages.some(page => page.id === replace);
  const submit = async () => {
    if (!ai.connected) { onOpenAi(); return; }
    const sent = await ai.send({ kind, pageId: kind === 'edit' ? editor.pageId : needsReplace ? replace : null, cutout, note });
    // AI タブは見えるように開くが、端末にカーソルは置かない（打った文字が入力欄の書きかけになり、届けられなくなるため）。
    if (sent) { onOpenAi(); setNote(''); setOpen(false); }
  };
  return (
    <section className="native-thumbnail-ai-ask" aria-label="サムネを AI に頼む">
      {/* 上の帯の「AI に頼む」（AI の画面を開く入口）と名前が重ならないように「サムネを」を付ける（添削 F3）。 */}
      <button type="button" className="btn-ghost native-thumbnail-ai-ask-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>サムネを AI に頼む</button>
      {open && <div className="native-thumbnail-ai-ask-form">
        <fieldset><legend>頼むこと</legend>
          <label><input type="radio" name="thumbnail-ai-kind" checked={kind === 'new'} onChange={() => setKind('new')} />新しい案を作る</label>
          <label><input type="radio" name="thumbnail-ai-kind" checked={kind === 'edit'} onChange={() => setKind('edit')} />選んでいる案を直す（{editor.page.name}）</label>
        </fieldset>
        {needsReplace && <label className="native-thumbnail-row">入れ替える案
          <select aria-label="入れ替える案" value={replace} onChange={event => setReplace(event.target.value)}>
            <option value="">選んでください</option>
            {pages.map(page => <option key={page.id} value={page.id}>{page.name}</option>)}
          </select></label>}
        <fieldset><legend>人物の切り抜き</legend>
          {THUMBNAIL_AI_CUTOUTS.map(value => <label key={value}><input type="radio" name="thumbnail-ai-cutout" checked={cutout === value}
            disabled={value === 'yes' && blocked !== null} onChange={() => setCutout(value)} />{THUMBNAIL_AI_CUTOUT_LABEL[value]}</label>)}
          {blocked && <p className="native-thumbnail-note" data-state="cutout-unavailable">{blocked}。「AI に任せる」では切り抜かずに作ります</p>}
        </fieldset>
        <label className="native-thumbnail-row">ひとこと<input aria-label="ひとこと" maxLength={100} value={note} onChange={event => setNote(event.target.value.replace(/\n/g, ' '))} /></label>
        <button type="button" className="btn-primary" disabled={!ready || ai.busy || editor.disabled} onClick={() => void submit()}>
          {ai.connected ? 'AI タブに入れる' : 'AI タブを開く'}</button>
        {!ai.connected && <p className="native-thumbnail-note">AI の準備ができたら、もう一度押してください</p>}
        <ThumbnailReferences references={references} />
      </div>}
      {ai.error && <p className="native-thumbnail-note" data-state="failed">{ai.error}</p>}
      {ai.latest?.status && <p className="native-thumbnail-ai-state" role="status" data-state={ai.latest.status}>
        {ai.latest.label}{ai.latest.status === 'working' || ai.latest.status === 'researching' ? '（AI タブで質問していることがあります）' : ''}{ai.latest.message ? `: ${ai.latest.message}` : ''}</p>}
      {ai.latest?.canForce && <button type="button" className="btn-secondary" title={DELIVERY_TEXT.forceHelp} onClick={() => void ai.deliverNow()}>{DELIVERY_TEXT.forceButton}</button>}
    </section>
  );
}

/** つまみを畳んだ細い列に、サムネの AI 依頼が進行中・失敗の時だけ出す札。押すとつまみと依頼の欄を開く（入口そのものは上の帯へ移した。添削 F3）。 */
export function ThumbnailAiStatus({ ai, onOpen }: { ai: ThumbnailAi; onOpen(): void }) {
  const status = ai.latest?.status;
  if (!status || status === 'done') return null;
  const label = `サムネの AI 依頼${ai.latest?.label ? `（${ai.latest.label}）` : ''}`;
  return <button type="button" className="btn-ghost native-header-icon native-thumbnail-ai-shortcut" aria-label={label} title={label}
    data-state={status} onClick={onOpen}><Icon name="sparkles" /></button>;
}
