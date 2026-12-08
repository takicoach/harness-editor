import type { Page } from 'playwright-core';

/** 枠に出ていない道具は、同じ枠のメニューから選ぶ。 */
export async function pickTool(page: Page, slot: string, name: string): Promise<void> {
  const tools = page.getByRole('radiogroup', {name:'工具', exact:true});
  const current = tools.getByRole('radio', {name, exact:true});
  if (await current.count()) {
    await current.click();
    return;
  }
  await tools.locator(`[data-tool-slot="${slot}"]`).click({button:'right'});
  await page.getByRole('menu', {name:'関連する道具', exact:true}).getByRole('menuitemradio', {name, exact:true}).click();
}

export async function openAddMenu(page: Page) {
  await timelineAddButton(page).click();
  return page.getByRole('menu', {name:'追加', exact:true});
}

type AddItem = 'テロップ' | 'タイトル' | '図形' | '画像' | 'BGM' | '効果音';
const legacyAdd: Record<AddItem, string> = {
  テロップ:'T テキスト', タイトル:'タイトル', 図形:'図形', 画像:'＋ 画像', BGM:'＋ BGM', 効果音:'＋ 効果音',
};
export function timelineAddButton(page: Page) {
  return page.locator('.native-timeline-toolbar').getByRole('button', {name:'追加', exact:true});
}

export async function addButton(page: Page, name: AddItem) {
  const trigger = timelineAddButton(page);
  return await trigger.count() ? trigger : page.getByRole('toolbar', {name:'追加',exact:true})
    .getByRole('button', {name:legacyAdd[name],exact:true});
}

/** 同じ追加操作をタイムラインのメニューかプレビュー横の道具列から呼ぶ。 */
export async function pickAdd(page: Page, name: AddItem, shape?: string): Promise<void> {
  if (await timelineAddButton(page).count()) {
    const menu = await openAddMenu(page);
    await menu.getByRole('menuitem', {name, exact:true}).click();
  } else {
    await (await addButton(page,name)).click();
  }
  if (shape) await page.getByRole('menu', {name:'図形の種類',exact:true})
    .getByRole('menuitem', {name:shape,exact:true}).click();
}
