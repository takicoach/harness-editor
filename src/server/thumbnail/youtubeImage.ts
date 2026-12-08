/**
 * YouTube の動画のサムネの取り先の候補（計画 4）。
 * 提供元が返す thumbnail は hqdefault.jpg（480x360・上下に黒帯）のことがあり、そのまま手本にすると人物の位置と大きさが黒帯の分だけずれて見える。
 * 同じ動画の黒帯の無い 16:9（maxresdefault・hq720 は 1280x720、mqdefault は 320x180）を、大きい順に試す。host は変えない。
 * 形が合わない URL（host が違う・動画の ID が違う・名前が標準でない）は、書き換えずにそのまま 1 つだけ返す。
 */
const SIZES = ['maxresdefault', 'hq720', 'mqdefault'] as const;
const PATH = /^\/vi\/([A-Za-z0-9_-]{6,20})\/[A-Za-z0-9]+\.jpg$/;

export function youtubeImageUrls(video: { videoId: string; thumbnailUrl: string }, host: string): string[] {
  let url: URL;
  try { url = new URL(video.thumbnailUrl); } catch { return [video.thumbnailUrl]; }
  const match = PATH.exec(url.pathname);
  if (url.protocol !== 'https:' || url.hostname !== host || url.port || url.username || url.password || !match || match[1] !== video.videoId) return [video.thumbnailUrl];
  return SIZES.map(size => `https://${host}/vi/${video.videoId}/${size}.jpg`);
}
