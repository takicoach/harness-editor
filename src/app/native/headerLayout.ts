/** 上の帯は 1 段 44px 固定。幅がこの値未満なら段階的に縮める（ブランド名を隠す・題名を短く・「AI の作業」はアイコンだけ・自動保存は切替だけ）。
 *  詰める幅は 1280px（添削の「詰める幅」。2026-11-30 の 3 群の並び＝元に戻す｜AIの作業・通知・…｜AI に頼む・書き出し でも同じ段）。 */
export const HEADER_COMPACT_BELOW=1280;
export function headerCompact(width:number):boolean{
  return Number.isFinite(width)&&width>0&&width<HEADER_COMPACT_BELOW;
}
