import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SLIDES_REQUEST_WORKFLOW } from './agentPrompts';

describe('スライドの手順書', () => {
  it('共通の約束は、命令・スキーマ・修復回数・operationId・画像の扱いを含む', () => {
    for (const word of ['harness-editor slides read', 'harness-editor slides validate', 'harness-editor slides apply-outline', 'harness-editor slides apply-pages', 'harness-editor slides runs', 'harness-slides-outline/1', 'harness-slides-page/1',
      '2 回まで', 'operationId', 'regenerate=true', '枠を空けたまま']) expect(SLIDES_REQUEST_WORKFLOW).toContain(word);
  });
  it('「AI の使い方」の文書に同じ文言と、確認済みの環境の表がある', () => {
    const manual = readFileSync('docs/AIの使い方.md', 'utf8');
    expect(manual).toContain(SLIDES_REQUEST_WORKFLOW);
    expect(manual).toContain('### AI が読む手順（harness-editor guide slides）');
    expect(manual).toContain('## 7. スライドを AI に作らせる');
    expect(manual).toContain('| 確かめたこと | Claude（AI タブ） | Codex（AI タブ） | 貼り付け |');
  });
});
