import { describe, expect, it } from 'vitest';
import { imageSize, sniffImageType } from './imageSniff';

describe('sniffImageType', () => {
  it('PNG・JPEG・WebP を先頭の印で見分ける', () => {
    expect(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe('png');
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('jpeg');
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'))).toBe('webp');
  });
  it('拡張子が画像でも中身が違えば null。短すぎても null', () => {
    expect(sniffImageType(Buffer.from('GIF89a\0\0\0\0\0\0', 'latin1'))).toBeNull();
    expect(sniffImageType(Buffer.from('<svg xmlns=', 'latin1'))).toBeNull();
    expect(sniffImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});

describe('imageSize', () => {
  it('PNG・JPEG・WebP（VP8X）の縦横を先頭から読む', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 5, 0, 0, 0, 2, 0xd0])]);
    expect(imageSize(png)).toEqual({ type: 'png', width: 1280, height: 720 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x68, 0x01, 0xe0, 3, 1, 0x22, 0]);
    expect(imageSize(jpeg)).toEqual({ type: 'jpeg', width: 480, height: 360 });
    const vp8x = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X', 'latin1'), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([0x9f, 0x0f, 0x00, 0x37, 0x08, 0x00])]);
    expect(imageSize(vp8x)).toEqual({ type: 'webp', width: 4000, height: 2104 });
  });
  it('画像でない・途中で切れている時は null', () => {
    expect(imageSize(Buffer.from('<svg/>'))).toBeNull();
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4]))).toBeNull();
  });
});
