import { describe, expect, it } from 'vitest';
import { youtubeImageUrls } from './youtubeImage';

const host = 'i.ytimg.com';
describe('youtubeImageUrls', () => {
  it('hqdefault（黒帯つき）の URL から、同じ動画の黒帯の無い大きい順の候補を作る。host は変えない', () => {
    expect(youtubeImageUrls({ videoId: 'dQw4w9WgXcQ', thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }, host)).toEqual([
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg']);
  });
  it('形が合わない URL（host・動画の ID・名前・転送先・資格情報つき・http）は書き換えずそのまま 1 つだけ返す', () => {
    const credentialed = new URL('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    credentialed.username = 'u';
    credentialed.password = 'p';
    for (const thumbnailUrl of ['https://i.ytimg.com.evil.example/vi/dQw4w9WgXcQ/hqdefault.jpg', 'https://i.ytimg.com/vi/otherother1/hqdefault.jpg', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq_live.jpg',
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg/extra', credentialed.href, 'http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      'https://i.ytimg.com:8443/vi/dQw4w9WgXcQ/hqdefault.jpg', 'not a url'])
      expect(youtubeImageUrls({ videoId: 'dQw4w9WgXcQ', thumbnailUrl }, host), thumbnailUrl).toEqual([thumbnailUrl]);
  });
});
