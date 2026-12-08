/** 音声指示の文字化は同時に 1 本だけ（モデルのメモリを動画の文字起こしと取り合うため）。 */
export class VoiceNoteSlot {
  private active: { projectId: string; controller: AbortController } | null = null;
  activeCount(): number { return this.active ? 1 : 0; }
  /** 空いていれば枠を取り、中断用の controller を返す。埋まっていれば null。 */
  acquire(projectId: string): AbortController | null {
    if (this.active) return null;
    const controller = new AbortController();
    this.active = { projectId, controller };
    return controller;
  }
  /** 子プロセスの終了と一時フォルダの削除を待ってから呼ぶ。 */
  release(controller: AbortController): void { if (this.active?.controller === controller) this.active = null; }
  killAll(): void { this.active?.controller.abort(new Error('サーバーを停止します')); }
}

export const voiceNotes = new VoiceNoteSlot();
