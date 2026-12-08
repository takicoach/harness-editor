/**
 * 適用の直前の照合（束 D1）。受け口（cli/api.ts）は命令が名指しした案件で依頼を照合するが、実際の書き込み先は
 * 担当を決めた後（EditorAgentService.applyTarget）に決まる（--sessionId だけなら、その画面が今開いている案件）。
 * そこで依頼の案件と違うと分かったら、この例外で受け口へ戻し、受け口が依頼の台帳に「止めた」記録を残して AI に断る。
 * 台帳に依存しない小さな型にしておく（編集のサービスから台帳の単体を読み込まないため）。
 */
export class AiRequestTargetMismatch extends Error {
  constructor(readonly targetProjectId: string) {
    super(`REQUEST_PROJECT_MISMATCH: 書き込み先の案件（${targetProjectId}）が依頼の案件と違います`);
    this.name = 'AiRequestTargetMismatch';
  }
}
