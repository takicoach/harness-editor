import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';

const workspace=readFileSync('src/app/native/NativeWorkspace.tsx','utf8');

it('畳むボタンは文字の矢印を使わない',()=>{
  expect(workspace).not.toContain('>‹<');
  expect(workspace).not.toContain('>›<');
  expect(workspace).not.toContain('>▶<');
});
// F11（2026-11-30 の添削）: 左は工具の高さ（24px）のアイコンだけ。右欄の開閉は右端の縦タブ（O7、2026-12-01）が受け持ち、畳むボタンを置かない。
it('左は Icon だけ（文字なし）。名前は吹き出しと aria-label、aria-expanded は変えない',()=>{
  expect(workspace).toContain('aria-label="左パネルを畳む"');
  expect(workspace).not.toContain('aria-label="右パネルを畳む"');
  expect(workspace).toMatch(/native-column-collapse"[^\n]*?aria-label="左パネルを畳む" data-tip="左パネルを畳む"[^\n]*?>\s*<Icon name="chevron-left" size=\{14\} strokeWidth=\{2\.75\} \/><\/button>/);
});
it('左の畳むボタンはタブの前（左上の角）。右欄の上は名前＋件数の見出し',()=>{
  expect(workspace).toMatch(/aria-label="左パネルを畳む"[^\n]*\n\s*<NativeLeftPanelTabs/);
  expect(workspace).toContain('className="native-dock-title"');
  expect(workspace).toContain('<NativeActivityBar');
});
/**
 * `<NativeProjectList …>` の開始タグだけを切り出す。ファイル全文に `onCollapse` が無いことを
 * 見る書き方だと、同じファイルの別用途の `onCollapse`（選択を 1 件外すハンドラ）で落ちる。
 * 検査したいのは「この要素へ渡していない」ことなので、要素の属性の中だけを見る。
 * `{}` の入れ子と文字列を数えながら、深さ 0 の `/>` または `>` で終わらせる。
 */
const openingTags=(source:string,name:string):string[]=>{
  const tags:string[]=[];
  for(let at=source.indexOf(`<${name}`);at>=0;at=source.indexOf(`<${name}`,at+1)){
    if(/[\w$]/.test(source[at+1+name.length]??''))continue;   // <NativeProjectListItem のような別名を拾わない
    let depth=0,quote='';
    for(let i=at+1+name.length;i<source.length;i++){
      const ch=source[i]!;
      if(quote){if(ch===quote&&source[i-1]!=='\\')quote='';continue;}
      if(ch==='\''||ch==='"'||ch==='`'){quote=ch;continue;}
      if(ch==='{')depth++;
      else if(ch==='}')depth--;
      else if(depth===0&&ch==='>'){tags.push(source.slice(at,i+1));break;}
    }
  }
  return tags;
};
it('左パネルの畳むボタンは 1 つだけ（NativeProjectList へは渡さない）',()=>{
  const tags=openingTags(workspace,'NativeProjectList');
  expect(tags,'NativeWorkspace に <NativeProjectList> が無い（検査が空振りしている）').toHaveLength(1);
  expect(tags[0]).not.toContain('onCollapse');
  expect(readFileSync('src/app/native/NativeProjectList.tsx','utf8')).not.toContain('onCollapse');
});
it('レールはタブの一覧（アイコン）を受け取り、縦書きラベルを渡さない',()=>{
  expect(workspace).toContain('items={LEFT_RAIL_ITEMS}');
  expect(workspace).not.toMatch(/NativeColumnRail[^\n]*label=/);
});
it('畳むボタンと畳んだレールの開くボタンは同じ形（24px 角・アイコンだけ）',()=>{
  const css=readFileSync('src/app/native/native-restoration.css','utf8');
  const rule=css.match(/\.native-column-collapse,\s*\.native-column-rail-open\s*\{([^}]*)\}/);
  expect(rule).not.toBeNull();
  expect(rule![1]).toMatch(/width\s*:\s*var\(--btn-h-tool,24px\)/);
  expect(rule![1]).toMatch(/height\s*:\s*var\(--btn-h-tool,24px\)/);
});
