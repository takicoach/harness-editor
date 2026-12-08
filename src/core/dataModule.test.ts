import { describe, it, expect } from 'vitest';
import { evalDataModule } from './dataModule';

describe('evalDataModule', () => {
  it('式を含む export を評価できる', () => {
    const out = evalDataModule('export const x = 1 + 2;');
    expect(out.x).toBe(3);
  });

  it('型注釈を剥がしてファイル内関数を実行できる', () => {
    const src = 'const toFrame = (ms: number): number => ms * 2;\nexport const a = [toFrame(3)];';
    const out = evalDataModule(src);
    expect(out.a).toEqual([6]);
  });

  it('import をスタブで差し替える', () => {
    const src =
      "import { FPS } from '../videoConfig';\nexport const f = FPS;";
    const out = evalDataModule(src, { '../videoConfig': { FPS: 60 } });
    expect(out.f).toBe(60);
  });

  it('未登録の import は空オブジェクトになる', () => {
    const src = "import type { T } from './telopTypes';\nexport const v = 1;";
    const out = evalDataModule(src, {});
    expect(out.v).toBe(1);
  });

  // 2026-10-13: vm の中で作られた値は別レルムの Object / Array で、新形式の検査（validate.ts）が
  // 「通常のJSONオブジェクトではない」と弾き、手で動かした字幕を持つ旧案件を変換できなかった。
  it('配列・オブジェクトはこちら側の Array / Object として返す', () => {
    const out = evalDataModule('export const telopData = [{ id: 1, position: { x: -0.5, y: -1 }, tags: ["a"] }];');
    const telops = out.telopData as Array<{ position: object; tags: unknown[] }>;
    expect(Object.getPrototypeOf(telops)).toBe(Array.prototype);
    expect(Object.getPrototypeOf(telops[0])).toBe(Object.prototype);
    expect(Object.getPrototypeOf(telops[0]!.position)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(telops[0]!.tags)).toBe(Array.prototype);
    expect(telops).toEqual([{ id: 1, position: { x: -0.5, y: -1 }, tags: ['a'] }]);
  });

  it('写し直しても値は変えない（非有限値・関数・穴・共有参照）', () => {
    const out = evalDataModule('const p = { x: 1 };\nexport const bad = [NaN, Infinity];\nexport const fn = () => 1;\nexport const holes = [1, , 3];\nexport const shared = [p, p];\nexport const bare = Object.create(null);');
    expect(out.bad).toEqual([NaN, Infinity]); // 後段の assertFiniteNumbers が見つけられるよう null にしない
    expect((out.fn as () => number)()).toBe(1);
    const holes = out.holes as unknown[];
    expect(holes).toHaveLength(3);
    expect(1 in holes).toBe(false);
    const shared = out.shared as object[];
    expect(shared[0]).toBe(shared[1]);
    expect(Object.getPrototypeOf(out.bare)).toBeNull();
  });

  it('`__proto__` という名前の項目は項目のまま写す', () => {
    const out = evalDataModule('export const v = JSON.parse(\'{"__proto__": {"polluted": true}, "x": 1}\');');
    const v = out.v as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toEqual(['__proto__', 'x']);
    expect((v as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

