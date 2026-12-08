import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNativeProject, disposeSamples, ffmpeg, makeSampleDir, makeVideo, materialTab, openNative, session, settled, storedDocument } from './native-edit-helpers';
import { removeTempProject } from './helpers';

async function openSource(page: Page, id: string) {
  await openNative(page, id);
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.getByRole('tab', { name: '素材', exact: true }).click();
  await page.getByRole('button', { name: 'main.mp4', exact: true }).dblclick();
  return page.locator('.native-edit-source');
}

test('Delete、Backspace、右クリックで隙間を詰めても保護した段は動かない', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-gap-routing-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    await openSource(page, project.id);
    const before = await session(page, project.id);
    const picture = before.document.clips.find(clip => clip.content.kind === 'video')!;
    const originalAudio = before.document.clips.find(clip => clip.content.kind === 'audio')!;
    const gapFrames = picture.durationFrames / 2;
    const stationary = { ...originalAudio, id: 'protected-audio', trackId: 'protected-track', startFrame: gapFrames, linkGroupId: undefined };
    const setup = await page.request.post(`/api/sequence/command?id=${project.id}`, { data: {
      sessionId: before.sessionId, expectedRevision: before.document.revision, executionId: 'setup-gap-routing',
      command: { type: 'batch', commands: [
        { type: 'move', clipIds: [picture.id], deltaFrames: gapFrames },
        { type: 'add-track', track: { id: stationary.trackId, kind: 'audio', name: '固定音声', enabled: true } },
        { type: 'insert', clips: [stationary] },
      ] },
    } });
    expect(setup.ok(), await setup.text()).toBe(true);
    await openSource(page, project.id);
    const follow = page.getByRole('button', { name: '固定音声を詰める編集に追従', exact: true });
    const visualTrack = before.document.tracks.find(track => track.id === picture.trackId)!;
    const lock = page.getByRole('button', { name: `${visualTrack.name}をロック`, exact: true });
    const clips = async () => (await session(page, project.id)).document.clips;
    const starts = async () => (await clips()).map(clip => [clip.id, clip.startFrame]);
    const original = await starts();
    expect(original).toEqual(expect.arrayContaining([[picture.id, gapFrames], [originalAudio.id, gapFrames], [stationary.id, gapFrames]]));
    const visual = page.locator(`[data-native-track="${picture.trackId}"]`);
    const undo = page.getByRole('button', { name: '元に戻す', exact: true });
    const clickGap = async (button: 'left' | 'right') => {
      const header = await visual.locator('.native-track-label').boundingBox();
      const next = await visual.locator(`[data-native-clip-id="${picture.id}"]`).boundingBox();
      expect(header && next).toBeTruthy();
      const headerEnd = header!.x + header!.width;
      expect(next!.x).toBeGreaterThan(headerEnd);
      await page.mouse.click((headerEnd + next!.x) / 2, next!.y + next!.height / 2, { button });
      if (button === 'left') await expect(page.locator('.native-timeline .native-range')).toBeVisible();
    };
    for (const key of ['Delete', 'Backspace']) {
      await expect(follow).toHaveAttribute('aria-pressed', 'true');
      await clickGap('left');
      await follow.click();
      await expect(follow).toHaveAttribute('aria-pressed', 'false');
      await page.keyboard.press(key);
      await expect.poll(async () => (await clips()).find(clip => clip.id === picture.id)?.startFrame).toBe(0);
      expect.soft(await starts(), `${key}: 選択してから追従を切る`)
        .toEqual(original.map(([id]) => [id, id === stationary.id ? gapFrames : 0]));
      await undo.click();
      await expect.poll(starts).toEqual(original);
      await settled(page, project.id);
      await follow.click();
    }
    await follow.click();
    await clickGap('left');
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Shift+Delete');
    await expect.poll(starts).toEqual(original.map(([id]) => [id, 0]));
    await undo.click();
    await expect.poll(starts).toEqual(original);
    await settled(page, project.id);
    await clickGap('left');
    await lock.click();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.native-timeline .native-range')).toHaveCount(0);
    await page.keyboard.press('Delete');
    expect(await starts()).toEqual(original);
    await lock.click();
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await follow.click();
    for (const input of ['menu', 'Delete', 'Backspace']) {
      await clickGap(input === 'menu' ? 'right' : 'left');
      if (input === 'menu') await page.getByRole('menuitem', { name: 'この隙間を詰める', exact: true }).click();
      else await page.keyboard.press(input);
      await expect.poll(starts, { message: input, timeout: 2500 }).toEqual(original.map(([id]) => [id, id === stationary.id ? gapFrames : 0]));
      if (input === 'Backspace') {
        await page.getByRole('button', { name: '保存', exact: true }).click();
        await expect(page.locator('.native-save-state')).toHaveText('保存済み');
        expect(storedDocument(project.dir).clips.map(clip => [clip.id, clip.startFrame])).toEqual(await starts());
      }
      await undo.click();
      await expect.poll(starts).toEqual(original);
    }
    await page.locator(`[data-native-clip-id="${stationary.id}"]`).click();
    await page.keyboard.press('Delete');
    await expect.poll(starts).toEqual(original.filter(([id]) => id !== stationary.id));
    await undo.click();
    await expect.poll(starts).toEqual(original);
    const audioTrack = before.document.tracks.find(track => track.id === originalAudio.trackId)!;
    await page.getByRole('button', { name: `${audioTrack.name}を詰める編集に追従`, exact: true }).click();
    await clickGap('left');
    await page.keyboard.press('Delete');
    await expect(page.getByText(/リンクした映像と音声の同期を保つため/)).toBeVisible();
    expect(await starts()).toEqual(original);
    await clickGap('right');
    await page.getByRole('menuitem', { name: 'この隙間を詰める', exact: true }).click();
    await expect(page.getByText(/リンクした映像と音声の同期を保つため/)).toBeVisible();
    expect(await starts()).toEqual(original);
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});

test('見本の元の対象・ロック・素材挿入・詰める削除が使える', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-track-routing-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    const source = await openSource(page, project.id);
    const before = (await session(page, project.id)).document;
    const visual = before.tracks.find(track => track.kind === 'visual')!;
    const audio = before.tracks.find(track => track.kind === 'audio')!;
    const target = page.getByRole('button', { name: `${visual.name}を対象にする`, exact: true });
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    await target.click();
    await expect(target).toHaveAttribute('aria-pressed', 'false');
    await target.click();
    const lock = page.getByRole('button', { name: `${audio.name}をロック`, exact: true });
    await lock.click();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await lock.click();
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await source.getByRole('button', { name: 'インサート', exact: true }).click();
    await expect.poll(async () => (await session(page, project.id)).document.clips.length).toBe(before.clips.length + 2);
    const inserted = (await session(page, project.id)).document.clips.find(clip => !before.clips.some(old => old.id === clip.id) && clip.content.kind === 'video')!;
    await page.locator(`[data-native-clip-id="${inserted.id}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '後ろを詰めて削除' }).click();
    await expect.poll(async () => (await session(page, project.id)).document.clips.map(clip => [clip.trackId, clip.startFrame]))
      .toEqual(before.clips.map(clip => [clip.trackId, clip.startFrame]));
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});

test('素材の行き先を対象トラックと別に指定して挿入できる', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-track-routing-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    const source = await openSource(page, project.id);
    const before = await session(page, project.id);
    const soundtrack = { ...before.document.clips.find(clip=>clip.content.kind==='audio')!,id:'stationary-audio',trackId:'stationary-track',linkGroupId:undefined };
    const setup = await page.request.post(`/api/sequence/command?id=${project.id}`, { data: {
      sessionId: before.sessionId, expectedRevision: before.document.revision, executionId: 'routing-tracks',
      command: { type: 'batch', commands: [
        {type:'add-track',track:{id:'picture-route',kind:'visual',name:'挿入先の映像',enabled:true}},
        {type:'add-track',track:{id:'sound-route',kind:'audio',name:'挿入先の音声',enabled:true}},
        {type:'add-track',track:{id:'stationary-track',kind:'audio',name:'後ろを動かさない音',enabled:true}},
        {type:'insert',clips:[soundtrack]},
      ] },
    } });
    expect(setup.ok(), await setup.text()).toBe(true);
    await openSource(page, project.id);
    const setupDocument=(await session(page,project.id)).document;
    const follow=page.getByRole('button',{name:'後ろを動かさない音を詰める編集に追従',exact:true});
    await expect(follow).toHaveAttribute('aria-pressed','true');
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed','false');
    const picture = page.getByRole('button',{name:'挿入先の映像に入れる素材を指定',exact:true});
    await picture.click({timeout:3500});
    await page.getByRole('button',{name:'挿入先の音声に入れる素材を指定',exact:true}).click();
    await expect(page.getByRole('button',{name:'挿入先の映像を対象にする',exact:true})).toHaveAttribute('aria-pressed','false');
    await page.getByRole('button',{name:'挿入先の映像をロック',exact:true}).click();
    await source.getByRole('button',{name:'インサート',exact:true}).click();
    await expect(page.locator('[data-native-toast-announcement]')).toContainText('ロック');
    expect((await session(page,project.id)).document.clips).toEqual(setupDocument.clips);
    await page.getByRole('button',{name:'挿入先の映像をロック',exact:true}).click();
    await source.getByRole('button',{name:'インサート',exact:true}).click();
    const placed = () => session(page,project.id).then(value=>value.document.clips.filter(clip=>!setupDocument.clips.some(old=>old.id===clip.id)));
    await expect.poll(async()=>(await placed()).map(clip=>clip.trackId).sort()).toEqual(['picture-route','sound-route']);
    await page.getByRole('button',{name:'保存',exact:true}).click();
    await expect(page.locator('.native-save-state')).toHaveText('保存済み');
    expect(storedDocument(project.dir).clips.find(clip=>clip.id===soundtrack.id)).toEqual(setupDocument.clips.find(clip=>clip.id===soundtrack.id));
    expect(storedDocument(project.dir).clips.filter(clip=>clip.trackId==='picture-route'||clip.trackId==='sound-route')).toHaveLength(2);
    const insertedPicture=(await placed()).find(clip=>clip.trackId==='picture-route')!;
    await page.locator(`[data-native-clip-id="${insertedPicture.id}"]`).click({button:'right'});
    await page.getByRole('menuitem',{name:'後ろを詰めて削除'}).click();
    await expect.poll(async()=>(await placed()).length).toBe(0);
    expect((await session(page,project.id)).document.clips.find(clip=>clip.id===soundtrack.id)).toEqual(setupDocument.clips.find(clip=>clip.id===soundtrack.id));
    const undo=page.getByRole('button',{name:'元に戻す',exact:true});
    await undo.click();
    await expect.poll(async()=>(await placed()).length).toBe(2);
    await undo.click();
    await expect.poll(async()=>(await placed()).length).toBe(0);
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});

test('音声だけの素材は映像の指定先がロック中でも音声の指定先へ挿入できる', async ({ page }) => {
  const samples = makeSampleDir();
  const project = await createNativeProject(page, 'native-audio-routing-tmp', makeVideo(join(samples, 'main.mp4')));
  try {
    const audioName = 'routing-tone.wav';
    const audioPath = join(samples, audioName);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=1', audioPath]);
    const upload = await page.request.post(`/api/sequence/upload?id=${project.id}&name=${audioName}&role=effect`, { data: readFileSync(audioPath) });
    expect(upload.ok(), await upload.text()).toBe(true);
    const { asset } = await upload.json() as { asset: { id: string } };
    const state = await session(page, project.id);
    const register = await page.request.post(`/api/sequence/register?id=${project.id}`, { data: {
      sessionId: state.sessionId, expectedRevision: state.document.revision, executionId: 'audio-routing-asset', assetIds: [asset.id],
    } });
    expect(register.ok(), await register.text()).toBe(true);
    const next = await session(page, project.id);
    const setup = await page.request.post(`/api/sequence/command?id=${project.id}`, { data: {
      sessionId: next.sessionId, expectedRevision: next.document.revision, executionId: 'audio-routing-track',
      command: { type: 'batch', commands: [
        { type: 'add-track', track: { id: 'empty-picture-route', kind: 'visual', enabled: true, name: 'ロックする映像先' } },
        { type: 'add-track', track: { id: 'audio-only-route', kind: 'audio', enabled: true, name: '音声素材の行き先' } },
      ] },
    } });
    expect(setup.ok(), await setup.text()).toBe(true);
    const source = await openSource(page, project.id);
    const before = (await session(page, project.id)).document;
    await page.getByRole('button', { name: 'ロックする映像先に入れる素材を指定', exact: true }).click();
    await page.getByRole('button', { name: 'ロックする映像先をロック', exact: true }).click();
    await page.getByRole('button', { name: '音声素材の行き先に入れる素材を指定', exact: true }).click();
    await materialTab(page, 'se');
    await page.getByRole('button', { name: audioName, exact: true }).dblclick();
    await source.getByRole('button', { name: 'インサート', exact: true }).click();
    const placed = async () => (await session(page, project.id)).document.clips.filter(clip => !before.clips.some(old => old.id === clip.id));
    await expect.poll(placed).toMatchObject([{ trackId: 'audio-only-route', content: { kind: 'audio', assetId: asset.id } }]);
    await page.getByRole('button', { name: '元に戻す', exact: true }).click();
    await expect.poll(placed).toEqual([]);
  } finally {
    await page.close();
    removeTempProject(project.dir);
    disposeSamples(samples);
  }
});
