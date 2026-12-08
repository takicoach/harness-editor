import {test,expect,type Page} from '@playwright/test';
import {existsSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {removeTempProject} from './helpers';
import {addText,createNativeProject,disposeSamples,expectAutoSaveOff,ffmpeg,makeSampleDir,makeVideo,openNative,session,settled} from './native-edit-helpers';
import type {SequenceDocument} from '../src/core/sequence/model';

/** お手本のスタイル（段階 1）: 確認欄 → コマ → 送る範囲の表示 → 手入力 → 保存 → 試し当て → 取り消し 1 回。AI の読みは単体と CLI の試験が見る。 */
test.use({viewport:{width:1600,height:1000},actionTimeout:15_000});
const BROWSE=resolve(import.meta.dirname,'.browse-root'),STYLES=resolve(import.meta.dirname,'../src/server/__fixtures__/.harness/styles');
let samples='',video='',reference='';
test.beforeAll(()=>{
  samples=makeSampleDir();video=makeVideo(join(samples,'main.mp4'));mkdirSync(BROWSE,{recursive:true});reference=join(BROWSE,`style-ref-${process.pid}.mp4`);
  ffmpeg(['-f','lavfi','-i','color=c=0x6e6e6e:s=640x360:r=30:d=12','-f','lavfi','-i','sine=frequency=330:sample_rate=48000:duration=12',
    '-vf','drawbox=x=140:y=286:w=360:h=60:color=black:t=fill,drawbox=x=170:y=300:w=300:h=30:color=yellow:t=fill','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',reference]);
});
test.afterAll(()=>{disposeSamples(samples);rmSync(reference,{force:true});});
const telopColors=(doc:SequenceDocument)=>doc.clips.filter(c=>c.content.kind==='telop').map(c=>c.content.kind==='telop'?c.content.appearance?.color:undefined);

async function twoCaptions(page:Page,id:string):Promise<void>{
  const first=await addText(page,id),original=(await settled(page,id)).document.clips.find(c=>c.id===first)!;
  await page.locator(`[data-native-clip-id="${first}"]`).click();
  const middle=original.startFrame+Math.floor(original.durationFrames/2);
  for(let step=0;step<Math.floor(middle/10);step++)await page.keyboard.press('Shift+ArrowRight');
  for(let step=0;step<middle%10;step++)await page.keyboard.press('ArrowRight');
  await expect.poll(async()=>Number(await page.locator('iframe[data-native-preview]').getAttribute('data-native-frame'))).toBe(middle);
  await settled(page,id);
  // ⌘K は命令の一覧を開く。分割は Control+K（tests/native-style-shape.spec.ts と同じ）。
  await page.keyboard.press('Control+K');
  await expect.poll(async()=>(await session(page,id)).document.clips.filter(c=>c.content.kind==='telop').length).toBe(2);
  await page.keyboard.press('Escape');
}

test('お手本から手入力でスタイルを作り、2 件の字幕に 1 回で当て、取り消し 1 回で戻る',async({page})=>{
  test.setTimeout(180_000);
  await expectAutoSaveOff(page);
  const project=await createNativeProject(page,'native-style-ref',video),before=new Set(existsSync(STYLES)?readdirSync(STYLES):[]);
  try{
    await openNative(page,project.id);
    await twoCaptions(page,project.id);
    // 何も選んでいない時の調整タブ（仕上げの既定は「すべて」で、案件全体の欄がそのまま出る。群の見出しは無い）。
    await page.getByRole('button',{name:'お手本から字幕のスタイルを作る'}).click();
    const dialog=page.getByRole('dialog',{name:'お手本から字幕のスタイルを作る'});
    await dialog.getByTestId('style-ref-file').setInputFiles(reference);
    await expect(dialog.getByRole('button',{name:'字幕のコマを探す'})).toBeDisabled();
    await dialog.getByLabel('自分の動画か、使う許可をもらっている動画です').check();
    await dialog.getByRole('button',{name:'字幕のコマを探す'}).click();
    // 送る範囲の表示はコマを選ぶ段でだけ出る。候補の数は発話の区間しだいで 16 より少ないこともある（12 秒の試料で 15 枚）。
    await expect(dialog.getByText('あなたの Claude か Codex に渡します',{exact:false})).toBeVisible({timeout:60_000});
    const frames=await dialog.locator('.style-ref-frame').count();
    expect(frames).toBeGreaterThanOrEqual(8);expect(frames).toBeLessThanOrEqual(16);
    await expect(dialog.locator('.style-ref-frame img').first()).toHaveJSProperty('complete',true);
    expect(await dialog.locator('.style-ref-frame img').first().evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await dialog.getByRole('button',{name:'AI を使わずに手で入れる'}).click();
    await dialog.getByLabel('文字色').fill('#ffdc00');
    await dialog.getByRole('button',{name:'この値で確かめる'}).click();
    // 色は見本＋名前が主で、#rrggbb は控えめな添え書き。
    await expect(dialog.locator('.style-ref-fields').getByText('黄色',{exact:true})).toBeVisible();
    await expect(dialog.locator('.style-ref-fields .style-ref-detail',{hasText:'#ffdc00'})).toBeVisible();
    await dialog.getByLabel('スタイルの名前').fill('e2e風');
    await dialog.getByRole('button',{name:'保存する'}).click();
    await expect(dialog).toHaveCount(0);
    expect(readdirSync(join(project.dir,'.harness','cache','style-measure'))).toEqual([]);

    await page.getByRole('button',{name:'保存したスタイルを当てる'}).click();
    const apply=page.getByRole('dialog',{name:'保存したスタイルを当てる'});
    await expect(apply.getByText('当てる字幕 2 件')).toBeVisible();
    const colorRows=apply.locator('.style-ref-change',{hasText:'文字色'});
    await expect(colorRows).toHaveCount(2);
    await expect(colorRows.first()).toContainText('白');await expect(colorRows.first()).toContainText('黄色');
    await apply.getByRole('button',{name:'「e2e風」を当てる'}).click();
    await expect(apply).toHaveCount(0);
    await expect.poll(async()=>telopColors((await settled(page,project.id)).document)).toEqual(['#ffdc00','#ffdc00']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async()=>telopColors((await settled(page,project.id)).document)).toEqual(['#ffffff','#ffffff']);
  }finally{
    for(const name of existsSync(STYLES)?readdirSync(STYLES):[])if(!before.has(name))rmSync(join(STYLES,name),{recursive:true,force:true});
    await page.goto('about:blank').catch(()=>undefined);
    removeTempProject(project.dir);
  }
});
