import { expect, it } from 'vitest';
import trackHelp from './trackHelpTopics';

// トラック配置の図鑑は公開版にも入る。有料の受け渡し（Track へのプロジェクト・XML）の話は paidHelpTopics.ts に置く。
it('トラック配置の図鑑は受け渡しの話を持たない', () => {
  const text = JSON.stringify(trackHelp);
  for (const term of ['プロジェクト形式', 'のプロジェクトでは', '書き出し時に知らせ', '.prproj', 'XML', '渡ります', '渡せます'])
    expect(text, term).not.toContain(term);
});
