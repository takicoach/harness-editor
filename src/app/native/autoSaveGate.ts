/** 自動保存を動かしてよいか。理由ごとに引数を分け、どの条件で止まるかをテストで固定する。 */
export interface AutoSaveGateInput {
  /** 利用者の自動保存トグル。 */
  autoSave: boolean;
  /** 保存済みの内容が外部で変わっている（読み直し待ち）。 */
  externalChange: boolean;
  /** 台本・設定欄・字幕の下書き入力中。 */
  drafting: boolean;
  /** 配置の操作・カット適用・境界調整の処理中。 */
  working: boolean;
  /** AI 編集の配達の結果が不明で一時停止中（利用者が再開するまで）。 */
  aiPaused: boolean;
  /** サーバーが「結果未確認の AI 編集がある」と言っている。 */
  needsReview: boolean;
}
/**
 * AI 接続（heartbeat）が offline かどうかは条件に入れない。守りたいのは「結果不明の AI 編集を人の保存で上書きしない」ことで、
 * それは aiPaused と needsReview が直接捕まえる。offline を代理指標にすると、AI 窓口だけが失敗している間に人の編集が未保存で残る。
 */
export function autoSaveGateOpen(input: AutoSaveGateInput): boolean {
  return input.autoSave && !input.externalChange && !input.drafting && !input.working && !input.aiPaused && !input.needsReview;
}
