export type AppEdition = 'free' | 'paid';

export const PAID_OFFER_TEXT = '有料プラグインを追加すると、素材パック・自動編集・ほかの編集ソフトとの受け渡しが使えます。';
/** 指示の欄の下端の 1 行（0.9.0。指示の機能は無料、指示に応える自動化と素材は有料）。文言は外に出す前に持ち主が決める。 */
export const NOTES_PAID_OFFER_TEXT = '指示に応える自動化スキルと素材は、有料プラグインで使えます。';
export const PAID_OFFER_URL: string = 'https://video-harness.app/plugin/';

export interface ExportOfferContext {
  edition?: AppEdition;
  exportOutcome: 'success' | 'failed' | 'cancelled' | 'running' | 'idle';
  shownThisSession: boolean;
  tutorialEnabled: boolean;
  tutorialRunning: boolean;
  setupOpen: boolean;
}

export function shouldShowExportOffer(context: ExportOfferContext): boolean {
  return context.edition === 'free' && context.exportOutcome === 'success' && !context.shownThisSession
    && context.tutorialEnabled && !context.tutorialRunning && !context.setupOpen;
}
