/** 先頭の印で画像の種類を判定する（拡張子では決めない）。参考画像の受け取りで使う。 */
export type SniffedImageType = 'png' | 'jpeg' | 'webp';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export function sniffImageType(head: Buffer): SniffedImageType | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}
/** 先頭から縦横の画素数を読む（PNG の IHDR・JPEG の SOF・WebP の VP8/VP8L/VP8X）。読めなければ null。 */
export function imageSize(head: Buffer): { type: SniffedImageType; width: number; height: number } | null {
  const type = sniffImageType(head);
  if (type === 'png') return head.length >= 24 && head.toString('latin1', 12, 16) === 'IHDR' ? { type, width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : null;
  if (type === 'jpeg') {
    let at = 2;
    while (at + 9 < head.length) {
      if (head[at] !== 0xff) return null;
      const marker = head[at + 1]!, length = head.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { type, width: head.readUInt16BE(at + 7), height: head.readUInt16BE(at + 5) };
      at += 2 + length;
    }
    return null;
  }
  if (type === 'webp' && head.length >= 30) {
    const chunk = head.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return { type, width: 1 + head.readUIntLE(24, 3), height: 1 + head.readUIntLE(27, 3) };
    if (chunk === 'VP8L' && head[20] === 0x2f) { const bits = head.readUInt32LE(21); return { type, width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }; }
    if (chunk === 'VP8 ' && head[23] === 0x9d && head[24] === 0x01 && head[25] === 0x2a) return { type, width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
  }
  return null;
}
