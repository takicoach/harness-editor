import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createNativeProject, disposeSamples, makeSampleDir, makeVideo, openNative, save, session, storedDocument } from './native-edit-helpers';
import { removeTempProject } from './helpers';

test('シーケンスのマーカー一覧から移動し、色・長さ・コメントを保存と取り消しで保つ', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-marker-list-tmp', makeVideo(join(samples, 'main.mp4')));
  const openMarkers = async () => {
    await openNative(page, project.id);
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await page.getByRole('tab', { name: 'マーカー', exact: true }).click();
    return page.getByRole('list', { name: 'マーカー一覧' });
  };
  try {
    const initial = await session(page, project.id);
    expect(initial.document.editNoteMarkerDetails).toBeUndefined();
    const seeded = await page.request.post(`/api/sequence/command?id=${project.id}`, { data: {
      sessionId: initial.sessionId, expectedRevision: initial.document.revision, executionId: 'marker-list-sample',
      command: { type: 'batch', commands: [
        { type: 'add-edit-note', text: '旧い目印', frame: 15, at: '2026-01-01T00:00:00.000Z', marker: {} },
        { type: 'add-edit-note', text: '後半の目印', frame: 90, at: '2026-01-01T00:00:01.000Z',
          marker: { color: 'sky', durationFrames: 12, comment: '差し替え候補' } },
      ] },
    } });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const list = await openMarkers();
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await list.getByTitle('後半の目印', { exact: true }).click();
    await expect(page.locator('iframe[data-native-preview]')).toHaveAttribute('data-native-frame', '90');
    await page.getByRole('button', { name: 'マーカーを追加', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'シーケンスのマーカー' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '後半の目印を書き直す', exact: true }).click();
    const details = dialog.getByRole('list', { name: 'マーカー一覧' });
    await expect(details.getByLabel('色')).toHaveValue('sky');
    await expect(details.getByLabel('長さ（フレーム）')).toHaveValue('12');
    await expect(details.getByLabel('コメント')).toHaveValue('差し替え候補');
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await save(page);
    await list.getByRole('button', { name: '後半の目印を削除', exact: true }).click();
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await save(page);
    const stored = storedDocument(project.dir);
    const colored = stored.editNotes!.find(note => note.text === '後半の目印')!;
    const old = stored.editNotes!.find(note => note.text === '旧い目印')!;
    expect(stored.editNoteMarkerDetails?.[colored.id]).toEqual({ color: 'sky', durationFrames: 12, comment: '差し替え候補' });
    expect(stored.editNoteMarkerDetails?.[old.id]).toBeUndefined();
    const reopened = await openMarkers();
    await expect(reopened.getByRole('listitem')).toHaveCount(2);
    const search = page.getByRole('searchbox', { name: 'マーカーを検索' });
    const color = page.getByRole('combobox', { name: 'マーカーの色' });
    await reopened.getByRole('button', { name: '後半の目印の名前を書き直す' }).click();
    const rename = reopened.getByRole('textbox', { name: '後半の目印の新しい名前' });
    await expect(rename).toBeFocused();
    await rename.fill('書きかけの名前');
    await search.fill('旧い目印');
    await expect(rename).toHaveCount(0);
    await search.clear();
    await expect(rename).toHaveValue('書きかけの名前');
    await expect(search).toBeFocused();
    await color.selectOption('default');
    await expect(rename).toHaveCount(0);
    await color.focus();
    await color.selectOption('');
    await expect(rename).toHaveValue('書きかけの名前');
    await expect(color).toBeFocused();
    await reopened.getByRole('button', { name: 'やめる', exact: true }).click();
    await search.fill('差し替え');
    await color.selectOption('sky');
    await expect(reopened.getByRole('listitem')).toHaveCount(1);
    await reopened.getByTitle('後半の目印', { exact: true }).click();
    await expect(page.locator('iframe[data-native-preview]')).toHaveAttribute('data-native-frame', '90');
    await color.selectOption('default');
    await expect(page.getByText('条件に合うマーカーがありません。')).toBeVisible();
    await search.clear();
    await reopened.getByTitle('旧い目印', { exact: true }).click();
    await expect(page.locator('iframe[data-native-preview]')).toHaveAttribute('data-native-frame', '15');
    await color.selectOption('');
    await page.locator('.native-track-visual [data-native-clip-id]').first().click();
    await expect(reopened.getByRole('listitem')).toHaveCount(2);
    expect((await session(page, project.id)).document.revision).toBe(stored.revision);
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});
