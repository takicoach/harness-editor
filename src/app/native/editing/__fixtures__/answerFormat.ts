/** 保存形式が新しくなる確認が出たら「続ける」と答える（確認そのものを見ない試験で、送る所まで進めるため）。execute が終わるまで短い間隔で答え続ける。 */
export function answerFormatConfirm<T extends { execute(...args: never[]): Promise<boolean>; answerFormatPrompt(proceed: boolean): void }>(session: T): T {
  const execute = ((...args: never[]) => {
    const result = session.execute(...args);
    let settled = false;
    void result.finally(() => { settled = true; });
    const pump = () => { if (settled) return; session.answerFormatPrompt(true); setTimeout(pump, 0); };
    setTimeout(pump, 0);
    return result;
  }) as T['execute'];
  return { ...session, execute };
}
