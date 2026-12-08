// src/app/native/NativeAiBand.tsx
import { Icon } from '../Icon';
interface Props {open:boolean;disabled:boolean;onOpen():void;onBack():void;
  /** 開いている時の文言。ホームの頭では「AI を閉じる」（既定は作業画面の「編集画面に戻る」）。頭に戻る印（chevron-left）を付ける。 */
  backLabel?:string}

/**
 * 右カラムの頭に置く AI の帯（#7）。AI をタブの 4 つ目に埋めず、常に見える場所へ出す。
 * `aria-controls` は付けない — 畳んでいる間はパネルが DOM に無いため（`NativeColumnRail` と同じ判断）。
 * 帯そのものが 1 つの押せるボタン。見た目は鋼の「AI に頼む」で全タブ共通（2026-11-29。古い緑の帯と星は撤去）。
 * 閉じている間だけ縁の canvas を持ち、steelRims.ts が色の移り変わる縁を描く（動くのはこの縁だけ）。
 */
export function NativeAiBand({open,disabled,onOpen,onBack,backLabel='編集画面に戻る'}:Props){
  return <button type="button" className="native-ai-band" data-tutorial="ai-panel" data-steel-ai
    aria-label={open?backLabel:'AI に頼む'} aria-expanded={open} disabled={disabled}
    onClick={()=>open?onBack():onOpen()}>
    {open ? <><Icon name="chevron-left" />{backLabel}</> : <>
      <canvas data-steel-ai-rim aria-hidden="true" width={1} height={1}/>
      <strong>AI</strong><span>に頼む</span>
    </>}
  </button>;
}
