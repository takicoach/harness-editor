import { chromium, expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { removeTempProject } from './helpers';
import { createNativeProject, disposeSamples, makeSampleDir, makeVideo, openNative } from './native-edit-helpers';
import { NATIVE_WORKSPACE_PRESETS_KEY } from '../src/app/native/viewState';

async function openWorkspaceManager(page: Page) {
  await page.getByRole('button', { name: 'その他', exact: true }).click();
  await page.getByText('作業画面', { exact: true }).hover();
  await page.getByText('作業画面を管理…', { exact: true }).click();
  return page.getByRole('dialog', { name: '作業画面', exact: true });
}

for (const fail of [false, true]) {
  test(`保存待ちの操作画面を${fail ? '失敗' : '成功'}後にEscで閉じられる`, async ({ page }) => {
    const samples = makeSampleDir();
    const project = await createNativeProject(page, 'native-workspace-presets-tmp', makeVideo(join(samples, 'main.mp4')));
    try {
      await openNative(page, project.id);
      await page.getByRole('button', { name: '編集', exact: true }).click();
      const manager = await openWorkspaceManager(page);
      const release = await page.evaluateHandle(key => new Promise<() => void>(ready => {
        void navigator.locks.request(key, () => new Promise<void>(unlock => ready(unlock)));
      }), NATIVE_WORKSPACE_PRESETS_KEY);
      try {
        if (fail) await page.evaluate(key => {
          const write = Storage.prototype.setItem;
          Storage.prototype.setItem = function (name, value) {
            if (this === localStorage && name === key) throw new DOMException('保存できません', 'QuotaExceededError');
            write.call(this, name, value);
          };
        }, NATIVE_WORKSPACE_PRESETS_KEY);
        const name = manager.getByLabel('現在の配置に付ける名前');
        await name.fill('待機の見本');
        await name.press('Enter');
        await expect(name).toBeDisabled();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Escape');
        // Escape while the write is pending must not dismiss the dialog.
        await expect(manager).toBeVisible();
        const focusedWhileWaiting = await manager.evaluate(element => element.contains(document.activeElement));
        await release.evaluate(unlock => unlock());
        await expect(manager.getByRole('status')).toHaveText(fail ? '作業画面を保存できませんでした。' : '作業画面を保存しました。');
        const restored = await name.evaluate(element => element === document.activeElement);
        await page.keyboard.press('Escape');
        await expect(manager).toBeHidden({ timeout: 2500 });
        expect(focusedWhileWaiting).toBe(true);
        expect(restored).toBe(true);
      } finally {
        await release.evaluate(unlock => unlock());
        await release.dispose();
      }
    } finally {
      await page.close();
      removeTempProject(project.dir);
      disposeSamples(samples);
    }
  });
}

for (const overlapping of ['save', 'delete'] as const) {
  test(`書き戻し直前に別タブの ${overlapping} が交差しても両方の変更を保つ`, async ({ page, context }) => {
    const other = await context.newPage();
    const moduleUrl = '/src/app/native/viewState.ts';
    await Promise.all([page.goto('/'), other.goto('/')]);
    const cases = overlapping === 'save' ? ['A'] : ['A', 'B'];
    await page.evaluate(async ({ moduleUrl, cases }) => {
      const api = await import(moduleUrl);
      for (const name of cases) await api.saveNativeWorkspacePreset(name, api.DEFAULT_NATIVE_ARRANGEMENT);
    }, { moduleUrl, cases });
    const otherMutation = await other.evaluateHandle(async ({ moduleUrl, overlapping }) => {
      const api = await import(moduleUrl);
      let result: unknown;
      return {
        start() {
          result = overlapping === 'save'
            ? api.saveNativeWorkspacePreset('B', api.DEFAULT_NATIVE_ARRANGEMENT)
            : api.deleteNativeWorkspacePreset('B', api.readNativeWorkspacePresetState().fingerprints.get('B'));
        },
        result: () => result,
      };
    }, { moduleUrl, overlapping });
    const barrierUrl = '**/__workspace-test-before-write';
    let crossed = false;
    await page.route(barrierUrl, async route => {
      await otherMutation.evaluate(operation => { operation.start(); });
      crossed = true;
      await route.fulfill({ status: 204 });
    });
    const deleted = await page.evaluate(async ({ moduleUrl, key }) => {
      const api = await import(moduleUrl);
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) {
          const gate = new XMLHttpRequest();
          gate.open('GET', '/__workspace-test-before-write', false);
          gate.send();
        }
        write.call(this, name, value);
      };
      try {
        return await api.deleteNativeWorkspacePreset('A', api.readNativeWorkspacePresetState().fingerprints.get('A'));
      } finally {
        Storage.prototype.setItem = write;
      }
    }, { moduleUrl, key: NATIVE_WORKSPACE_PRESETS_KEY });
    expect(crossed).toBe(true);
    expect(deleted).toBe(true);
    expect(await otherMutation.evaluate(async operation => await operation.result())).toBe(true);
    const stored = await other.evaluate(async url => (await import(url)).readNativeWorkspacePresets().map((entry: {name: string}) => entry.name), moduleUrl);
    expect(stored).toEqual(overlapping === 'save' ? ['B'] : []);
    await other.close();
  });
}

test('Web Locksがない環境では従来の保存を維持し個別削除を止める', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ moduleUrl, key }) => {
    const api = await import(moduleUrl);
    const original = JSON.stringify([{ name: '旧配置', arrangement: api.DEFAULT_NATIVE_ARRANGEMENT }]);
    localStorage.setItem(key, original);
    Object.defineProperty(navigator, 'locks', { value: undefined });
    const save = await api.saveNativeWorkspacePreset('新規', api.DEFAULT_NATIVE_ARRANGEMENT);
    const overwrite = await api.saveNativeWorkspacePreset('旧配置', { ...api.DEFAULT_NATIVE_ARRANGEMENT, left: 305 });
    const fingerprint = api.readNativeWorkspacePresetState().fingerprints.get('旧配置');
    const beforeDeletion = localStorage.getItem(key);
    const remove = await api.deleteNativeWorkspacePreset('旧配置', fingerprint);
    const unchanged = localStorage.getItem(key) === beforeDeletion;
    const stored = api.readNativeWorkspacePresets().map((entry: {name: string; arrangement: {left: number}}) => [entry.name, entry.arrangement.left]);
    const broken = JSON.stringify([...JSON.parse(beforeDeletion!), null]);
    localStorage.setItem(key, broken);
    return {
      save, overwrite, remove, stored, unchanged,
      recovery: await api.saveNativeWorkspacePreset('復旧', api.DEFAULT_NATIVE_ARRANGEMENT, {
        discardUnreadable: true, expectedUnreadableRaw: broken,
      }),
      readable: api.readNativeWorkspacePresets().length,
    };
  }, { moduleUrl: '/src/app/native/viewState.ts', key: NATIVE_WORKSPACE_PRESETS_KEY });
  expect(result).toEqual({
    save: true, overwrite: true, remove: 'unavailable',
    stored: [['旧配置', 305], ['新規', expect.any(Number)]], unchanged: true, recovery: true, readable: 3,
  });
});

test('別タブで作り直した同名の配置を古い選択から削除できない', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-workspace-presets-tmp', makeVideo(join(samples, 'main.mp4')));
  const other = await page.context().newPage();
  try {
    for (const editor of [page, other]) {
      await openNative(editor, project.id);
      await editor.getByRole('button', { name: '編集', exact: true }).click();
    }
    const remoteManager = await openWorkspaceManager(other);
    await remoteManager.getByLabel('現在の配置に付ける名前').fill('共通の配置');
    await remoteManager.getByRole('button', { name: '名前を付けて保存', exact: true }).click();
    await expect(remoteManager.getByRole('status')).toHaveText('作業画面を保存しました。');

    const staleManager = await openWorkspaceManager(page);
    await staleManager.getByLabel('保存した作業画面').selectOption('共通の配置');
    other.once('dialog', dialog => dialog.accept());
    await remoteManager.getByRole('button', { name: '選んだ配置を削除' }).click();
    await expect(remoteManager.getByRole('status')).toHaveText('作業画面を削除しました。');
    // 同じ配置内容で作り直しても、元の保存とは別のもの。
    await remoteManager.getByRole('button', { name: '名前を付けて保存', exact: true }).click();
    await expect(remoteManager.getByRole('status')).toHaveText('作業画面を保存しました。');

    const staleDelete = staleManager.getByRole('button', { name: '選んだ配置を削除' });
    page.once('dialog', dialog => dialog.accept());
    await staleDelete.click();
    await expect(staleManager.getByRole('status')).toHaveText('保存した作業画面が別の画面で変更されました。選び直してください。', { timeout: 4000 });
    await expect(staleManager.getByRole('option', { name: '共通の配置' })).toHaveCount(1);
    await expect(staleManager.getByLabel('保存した作業画面')).toHaveValue('');
    await expect(staleDelete).toBeDisabled();

    await staleManager.getByLabel('保存した作業画面').selectOption('共通の配置');
    const original = await page.evaluate(key => localStorage.getItem(key), NATIVE_WORKSPACE_PRESETS_KEY);
    const restore = await page.evaluateHandle(key => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) throw new DOMException('保存できません', 'QuotaExceededError');
        setItem.call(this, name, value);
      };
      return () => { Storage.prototype.setItem = setItem; };
    }, NATIVE_WORKSPACE_PRESETS_KEY);
    try {
      page.once('dialog', dialog => dialog.accept());
      await staleDelete.click();
      await expect(staleManager.getByRole('status')).toHaveText('作業画面を削除できませんでした。');
      await expect(staleManager.getByLabel('保存した作業画面')).toHaveValue('共通の配置');
      await expect(staleManager.getByLabel('保存した作業画面')).toBeFocused();
      expect(await page.evaluate(key => localStorage.getItem(key), NATIVE_WORKSPACE_PRESETS_KEY)).toBe(original);
    } finally {
      await page.evaluate(restoreStorage => restoreStorage(), restore);
      await restore.dispose();
    }

    other.once('dialog', dialog => dialog.accept());
    await remoteManager.getByRole('button', { name: '選んだ配置を削除' }).click();
    await expect(remoteManager.getByRole('status')).toHaveText('作業画面を削除しました。');
    page.once('dialog', dialog => dialog.accept());
    await staleDelete.click();
    await expect(staleManager.getByRole('status')).toHaveText('保存した作業画面が別の画面で変更されました。選び直してください。');
    await expect(staleManager.getByRole('option', { name: '共通の配置' })).toHaveCount(0);
  } finally {
    await other.close();
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});

test('選んだ作業画面だけを削除し、ブラウザ再起動後に残りを呼び出せる', async ({ page, baseURL, storageState }) => {
  if (!baseURL || !storageState || typeof storageState === 'string') {
    throw new Error('テスト用サーバーと初回案内を済ませた設定が必要です。');
  }
  const initialPreferences = storageState.origins.find(entry => entry.origin === new URL(baseURL).origin)?.localStorage;
  if (!initialPreferences) throw new Error('テスト用サーバーの初期設定がありません。');
  const samples = makeSampleDir();
  const profile = makeSampleDir();
  let project: Awaited<ReturnType<typeof createNativeProject>> | undefined;
  const launch = () => chromium.launchPersistentContext(profile, { baseURL, viewport: { width: 1600, height: 1000 } });
  let browser: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    project = await createNativeProject(page, 'native-workspace-presets-tmp', makeVideo(join(samples, 'main.mp4')));
    browser = await launch();
    await browser.addInitScript(items => {
      for (const { name, value } of items) localStorage.setItem(name, value);
    }, initialPreferences);
    let editor = browser.pages()[0] ?? await browser.newPage();
    await openNative(editor, project.id);
    await editor.getByRole('button', { name: '編集', exact: true }).click();
    const leftTab = (name: string) => editor.getByRole('tab', { name, exact: true });
    for (const [tab, name] of [['情報', '残す配置'], ['エフェクト', '削除する配置']] as const) {
      await leftTab(tab).click();
      const manager = await openWorkspaceManager(editor);
      await manager.getByLabel('現在の配置に付ける名前').fill(name);
      await manager.getByRole('button', { name: '名前を付けて保存' }).click();
      await expect(manager.getByLabel('保存した作業画面')).toHaveValue(name);
      await manager.getByRole('button', { name: '閉じる', exact: true }).click();
    }
    let manager = await openWorkspaceManager(editor);
    await manager.getByLabel('保存した作業画面').selectOption('削除する配置');
    const remove = manager.getByRole('button', { name: '選んだ配置を削除' });
    editor.once('dialog', dialog => dialog.dismiss());
    await remove.click({ timeout: 4000 });
    await expect(manager.getByRole('option', { name: '削除する配置' })).toHaveCount(1);
    editor.once('dialog', dialog => dialog.accept());
    await remove.click();
    await expect(manager.getByRole('status')).toHaveText('作業画面を削除しました。');
    await expect(manager.getByRole('option', { name: '削除する配置' })).toHaveCount(0);
    await expect(manager.getByRole('option', { name: '残す配置' })).toHaveCount(1);
    await manager.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(leftTab('エフェクト')).toHaveAttribute('aria-selected', 'true');
    await browser.close();
    browser = await launch();
    editor = browser.pages()[0] ?? await browser.newPage();
    await openNative(editor, project.id);
    await editor.getByRole('button', { name: '編集', exact: true }).click();
    manager = await openWorkspaceManager(editor);
    await expect(manager.getByRole('option', { name: '削除する配置' })).toHaveCount(0);
    await manager.getByRole('button', { name: '初期の配置に戻す' }).click();
    await expect(leftTab('プロジェクト')).toHaveAttribute('aria-selected', 'true');
    await editor.getByRole('button', { name: 'その他', exact: true }).click();
    await editor.getByText('作業画面', { exact: true }).hover();
    await expect(editor.getByText('削除する配置', { exact: true })).toHaveCount(0);
    await editor.getByText('残す配置', { exact: true }).click();
    await expect(leftTab('情報')).toHaveAttribute('aria-selected', 'true');
  } finally {
    await browser?.close();
    if (project) removeTempProject(project.dir);
    disposeSamples(profile);
    disposeSamples(samples);
  }
});
