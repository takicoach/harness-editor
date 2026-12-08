/**
 * 知らせ・受け渡しの報告書に載せる失敗理由。種類名（code か name）と 120 字までの要約だけにし、
 * 絶対パスはファイル名だけに縮める（FFmpeg の長い出力や Node のエラーのパスを利用者向けの文に出さない）。全文は呼び出し側が console.warn へ出す。
 */
export function shortFailureReason(error: unknown): string {
  const code = typeof error === 'object' && error !== null && typeof (error as {code?: unknown}).code === 'string'
    ? (error as {code: string}).code : undefined;
  const kind = code ?? (error instanceof Error ? error.name : 'Error');
  const message = (error instanceof Error ? error.message : String(error))
    // 引用符で囲んだパスは空白を含んでも 1 本（Node の open '…' など）。囲みの中の最後の区切りより前を外す。
    // 閉じの引用符は、後ろが文末・空白・句読点の物だけ（フォルダ名の It's の ' で切らない）
    .replace(/(['"`])((?:[A-Za-z]:)?[\\/][^\r\n]*?)\1(?=$|[\s,.;:)\]）])/g, (_all, quote: string, path: string) => `${quote}${path.split(/[\\/]/).pop()}${quote}`)
    // 囲みの無いパス（FFmpeg の「<パス>: 理由」など）は、区切りまでの 1 段に空白・括弧・' ・日本語を許し（「案件 (1)」「It's」など）、コロンで止める。
    // 空白か開き括弧の直後の区切りは次のパスの始まりなので、1 段の末尾には置かない（「a.wav to /…」の a.wav を消さない）
    // パスの始まりは文頭・空白・括弧・引用符の直後だけ（「30000/1001」のような分数の / をパスとみなさない）
    .replace(/(?<=^|[\s(（[「'"`])(?:[A-Za-z]:)?[\\/](?:(?:[^\\/"`\r\n:]*[^\\/"`\r\n:\s(（[])?[\\/])+/g, '')
    .replace(/\s+/g, ' ').trim();
  const text = message === kind ? '' : message.startsWith(kind) && /[:\s]/.test(message[kind.length]!)
    ? message.slice(kind.length).replace(/^[:\s]+/, '') : message;
  const chars = Array.from(text);
  const short = chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : text;
  return short ? `${kind}: ${short}` : kind;
}
