import {hasMotionEffect} from '../motion';
import type { ClipVisual } from './model';

/**
 * 「縦・正方形に合わせた拡大」（frameFill）の画像の位置。画像は拡大の箱（作品 × 拡大）の中に覆う（cover）大きさで置かれ、
 * 位置は箱を動かさず、箱の中で画像をずらす（CSS の object-position。置き方は NativeImage.tsx）。ずらす向きと量は
 * 「はみ出した分の x/2」なので、はみ出さない軸には効かない。値は object-position の割合（%）。
 */
export function coverObjectPosition(position: { x: number; y: number }): { x: number; y: number } {
  return { x: (1 - position.x) * 50, y: (1 - position.y) * 50 };
}

/**
 * frameFill の画像の中心の、作品の中心からのずれ（画素。右・下が正）。cover は覆う大きさ（作品の画素）、scale は配置の拡大。
 * coverObjectPosition の割合から出す（描画と同じ式）: 画像の左上 = (箱 − 画像) × 割合、箱の中の中心 = 箱 / 2。
 */
export function coverImageOffset(cover: { width: number; height: number }, resolution: { width: number; height: number }, placement: { x: number; y: number; scale: number }): { x: number; y: number } {
  const percent = coverObjectPosition(placement);
  const axis = (image: number, box: number, p: number) => (box - image) * (p / 100) + image / 2 - box / 2;
  return { x: axis(cover.width * placement.scale, resolution.width * placement.scale, percent.x), y: axis(cover.height * placement.scale, resolution.height * placement.scale, percent.y) };
}

/**
 * frameFill の画像を追加の編集配置へ運べない形か（運べない時は今までどおり「運べない」と知らせる）。位置の置き方が箱の中でのずれなので、
 * 箱が動く・回る・画面からはみ出さない形は、画像 1 枚の位置と拡大では表せない:
 * 回転・反転、箱が作品より小さい拡大（箱で切れる）、位置が ±1 を超える（画像が箱から外れて切れる）、画像モーション、クロップ、
 * （keys が false の時だけ）位置・拡大の点。出入りアニメは焼かない（外側の拡大が箱のずれにも掛かるため）ので、ここでは見ない。
 */
export function frameFillImageBlocked(visual: ClipVisual, options: { keys: boolean }): boolean {
  const { layout } = visual;
  if (hasMotionEffect(visual.motion) || (visual.crop && Object.values(visual.crop).some(side => side > 0))) return true;
  if (layout.rotation !== 0 || layout.flipH || layout.flipV || visual.look?.flipX) return true;
  const outside = (x: number, y: number, scale: number) => !(Math.abs(x) <= 1 && Math.abs(y) <= 1 && scale >= 1);
  if (outside(layout.position.x, layout.position.y, layout.scale)) return true;
  const lists = [visual.keyframes, ...Object.values(visual.propertyKeyframes ?? {})];
  for (const keys of lists) for (const key of keys ?? []) {
    const value = key.value;
    if (value.rotation !== undefined || value.flipH !== undefined || value.flipV !== undefined) return true;
    if (value.position !== undefined || value.scale !== undefined) {
      if (!options.keys) return true;
      if (outside(value.position?.x ?? layout.position.x, value.position?.y ?? layout.position.y, value.scale ?? layout.scale)) return true;
    }
  }
  return false;
}
