import {expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {canonicalSequenceContentBytes,parseSequence,parseSequenceValue,sequenceContentBytes} from './validate';
import {fixture} from './fixtures';
import type {SequenceDocument} from './model';

// 軽量化の手 2: 保存ファイルを開く経路（store）の解析を 1 回にし、内容ハッシュを正規形の写しから直接作る。
// 結果（文書と内容ハッシュの文字列）が従来の経路と 1 バイトも違わないこと。
/** 鍵の順を逆にし、有理数を未約分にし、0 を -0 にした「正規形でない」文書。 */
function messy():unknown{
  const reversed=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(reversed);
    if(value&&typeof value==='object'){const out:Record<string,unknown>={};for(const key of Object.keys(value).reverse())out[key]=reversed((value as Record<string,unknown>)[key]);return out;}
    return value;
  };
  const doc=reversed(JSON.parse(JSON.stringify(fixture()))) as SequenceDocument;
  doc.clips[0]!.clock.rate={num:2,den:2};doc.fps={num:60,den:2};
  return doc;
}
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
it('parseSequenceValue gives the same document as parseSequence of the same JSON',()=>{
  for(const source of [fixture(),messy()]){
    const text=JSON.stringify(source);
    expect(parseSequenceValue(JSON.parse(text))).toEqual(parseSequence(text));
    expect(JSON.stringify(parseSequenceValue(JSON.parse(text)))).toBe(JSON.stringify(parseSequence(text)));
  }
});
it('parseSequenceValue rejects what parseSequence rejects',()=>{
  const broken=JSON.parse(JSON.stringify(fixture()));broken.fps={num:0,den:1};
  expect(()=>parseSequence(JSON.stringify(broken))).toThrow();
  expect(()=>parseSequenceValue(broken)).toThrow();
  expect(()=>parseSequenceValue(undefined)).toThrow();
});
// 読み込んだ JSON の値はこの後どこからも参照されない（差分検証の trusted にはならない）。正規形の写しの記憶へ入れると、
// 案件の一覧を読むたびに記憶の表が数百万件ぶん膨らみ、空になっても 64 MB の表が残っていた（実測・ヒープスナップショット）。
it('parsing a saved file does not fill the canonical copy memo',()=>{
  const value=JSON.parse(JSON.stringify(messy())),inputs=new Set<unknown>();
  const walk=(node:unknown):void=>{if(node&&typeof node==='object'){inputs.add(node);for(const child of Object.values(node))walk(child);}};
  walk(value);
  const set=vi.spyOn(WeakMap.prototype,'set');
  parseSequenceValue(value);
  expect(set.mock.calls.filter(([key])=>inputs.has(key))).toHaveLength(0);
  set.mockRestore();
});
it('the content bytes of a parsed document are exactly sequenceContentBytes, revision excluded',()=>{
  for(const source of [fixture(),messy()]){
    const document=parseSequence(JSON.stringify(source));
    expect(canonicalSequenceContentBytes(document)).toBe(sequenceContentBytes(document));
    expect(sha(canonicalSequenceContentBytes({...document,revision:document.revision+5}))).toBe(sha(sequenceContentBytes(document)));
  }
});
