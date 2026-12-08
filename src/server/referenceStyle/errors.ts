/** 計測・保存の失敗。code は機械向け、message は利用者と AI 向けの日本語、recovery は AI への直し方。 */
export class StyleMeasureError extends Error{
  constructor(readonly code:string,message:string,readonly recovery?:string){super(message);this.name='StyleMeasureError';}
}
