// versions.concurrent.test.ts 用: 1 つのサーバープロセスの代わりに、同じ案件へ名前付きの版を続けて残す。
// 引数: 案件のフォルダ・印・回数。毎回字幕の文を変える（控えのファイルが毎回別になる）。鍵で断られたら少し待ってやり直す。
import { recordVersion } from '../versions.ts';
import { SequenceStore } from '../store.ts';

const [project, tag, times] = process.argv.slice(2);
const base = new SequenceStore(project).load().document;
for (let i = 0; i < Number(times); i++) {
  const document = structuredClone(base);
  const clip = document.clips.find(item => item.content.kind === 'telop');
  clip.content = { ...clip.content, data: { ...clip.content.data, text: `${tag}-${i}` } };
  for (let attempt = 0; ; attempt++) {
    try { recordVersion(project, { kind: 'named', label: `${tag}-${i}`, document }); break; }
    catch (error) {
      if (attempt >= 200 || !/進行中/.test(String(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
}
