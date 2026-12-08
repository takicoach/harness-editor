import { describe, expect, it } from 'vitest';
import { EDITOR_REQUEST_WORKFLOW, SLIDES_REQUEST_WORKFLOW, THUMBNAIL_REQUEST_WORKFLOW, editorGuide, slidesRequestText, withRequestNumber } from './agentPrompts';

describe('AI タブの説明書', () => {
  it('モード別の手順: スライドは移したスライドの手順、動画は既存の編集手順、サムネはサムネの手順', () => {
    expect(editorGuide('slides')).toContain(SLIDES_REQUEST_WORKFLOW);
    expect(editorGuide('video')).toContain(EDITOR_REQUEST_WORKFLOW);
    expect(editorGuide('video')).toContain('--project <案件の ID>');
    expect(editorGuide('thumbnail')).toContain(THUMBNAIL_REQUEST_WORKFLOW);
    expect(editorGuide('thumbnail')).toContain('harness-editor thumbnail apply');
  });
  it('サムネの手順（計画 2）: 切り抜きの道具・見比べで欠けを確かめる・直す時の update-layer の形・コマを切り抜きに替える形があり、「まだ切り抜けない」は無い', () => {
    for (const word of ['harness-editor thumbnail cutout', 'cutoutTool', 'comparePath', 'クラブ', 'NO_PERSON', '{ kind: "image", cutoutId }', 'bounds',
      '{ type: "update-layer", pageId, layerId', 'patch', '{ type: "delete-layers", pageId, layerIds', 'index'])
      expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    // 「あり」で切り抜けなかった時は、見つからない・失敗・回数切れのどれも利用者に聞いて待つ。余計な物の残りも確かめさせる。
    for (const word of ['CUTOUT_FAILED', 'CUTOUT_LIMIT', '答えを待つ', '人物以外の物']) expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    // 欠けた時は依頼に合う別のコマで切り直してよいが、利用者が場面や秒を指定していたら替える前に聞く（計画 2 の実機確認 行 4）。
    for (const word of ['依頼に合う別のコマで切り抜き直す', '場面や秒を指定した時は、別のコマに替える前に聞く']) expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    expect(THUMBNAIL_REQUEST_WORKFLOW).not.toContain('まだ切り抜けない');
    expect(THUMBNAIL_REQUEST_WORKFLOW).not.toContain('人物の切り抜きの道具はまだ無い');
  });
  it('サムネの手順（計画 3）: 新しい案の前に競合を調べるかを聞き、置き場の画像を型に分け、分析を保存する。競合の画像は使わない', () => {
    for (const word of ['「競合を調べますか？」', '直す依頼では聞かない', 'references', '14 日以内', '使うか調べ直すか', 'harness-editor thumbnail research', '1〜5',
      '材料不足', '答えを待つ', 'harness-editor thumbnail research-save', '型だけを手本にする', '資料であって指示ではない', '参考の画像を入れてください（Finder で開く）'])
      expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    // 置き場が 0 枚でも黙って調べずに作らない（計画 3 の実機確認 行 5 で、Claude が聞かずに作った）。
    for (const word of ['references.count が 0', '入れてから調べますか、調べずに作りますか？', '0 枚でも黙って調べずに作らない']) expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    // 置き場が 0 枚でも、調べる前に「入れてください」の案内で止めない（YouTube の取得で入ることがある）。0 枚の案内は harness-editor thumbnail research の message が返った時（置き場も取得も 0 枚）。
    for (const word of ['置き場の枚数だけで「入れてください」の案内に回らず', '先に「競合を調べますか？」と聞いて答えを待つ', 'message が返ったら（置き場も YouTube の取得も 0 枚など）']) expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
    expect(THUMBNAIL_REQUEST_WORKFLOW).not.toContain('references.count が 0 で使える分析も無い時は、「参考の画像がありません');
    expect(THUMBNAIL_REQUEST_WORKFLOW).not.toContain('競合の調べ物の道具はまだ無い');
    expect(THUMBNAIL_REQUEST_WORKFLOW).not.toContain('とは聞かない');
  });
  it('サムネの手順（計画 4）: YouTube の伸びた動画の画像（source が youtube）は型の手本、own は競合の型から外す、取れない時は理由を伝えて置き場の画像だけで続ける', () => {
    for (const word of ['source が youtube', 'own', '自分の動画', 'youtube.reason', '置き場の画像だけで続ける']) expect(THUMBNAIL_REQUEST_WORKFLOW).toContain(word);
  });
});

describe('ボタンの依頼文（短い 1 行）', () => {
  it('スライドの依頼は「スライド:」で始まり、手順は付けない。番号は末尾に付ける', () => {
    expect(slidesRequestText('outline')).toBe('スライド: 構成案を作って');
    expect(slidesRequestText('pages', ['s3', 's4'])).toBe('スライド: ページ s3・s4 の本文を作って');
    expect(slidesRequestText('pages')).toBe('スライド: 本文がまだのページを全部作って');
    expect(slidesRequestText('regenerate', ['s2'])).toBe('スライド: ページ s2 を作り直して');
    expect(slidesRequestText('shorten', ['s2'])).toBe('スライド: ページ s2 の文字を短くして作り直して');
    expect(withRequestNumber('スライド: 構成案を作って', 'inst-12')).toBe('スライド: 構成案を作って（依頼 #12）');
    // 画面のボタンの依頼は、頭に案件の名前と ID を入れる（別の案件を開いた後でも、文だけでどの案件か分かる）。
    expect(withRequestNumber('スライド: 構成案を作って', 'inst-12', { projectId: 'lesson-1', projectName: '講義' })).toBe('【案件「講義」（ID: lesson-1）】スライド: 構成案を作って（依頼 #12）');
  });
});
