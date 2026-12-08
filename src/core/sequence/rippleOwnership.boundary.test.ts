import { expect, it } from 'vitest';
import { applySequenceCommand } from './commands';
import { F0 } from './rippleScope.fixture';
import {ownershipCut} from './rippleOwnershipV2.fixture';
import {rational as r} from './time';
import { captionLedgers } from './speedCaptionLedger';
import { applyOwnershipV2, seedOwnershipV2, type OwnershipMaterial } from './rippleOwnershipV2';
import { createOwnershipV2IdAllocator } from './rippleOwnershipV2Ids';
import { validateOwnershipV2References, type OwnershipGraphContext } from './rippleOwnershipV2Wire';
import { parseSequence, serializeSequence, validateSequenceDocument } from './validate';
import { parseSequence as frozenV1Parse } from './__fixtures__/ownership-v1-reader/reader.mjs';
import { captionOwnershipEffects, clipOwnershipEffects, collectOwnershipMaterials, ownershipFragments, planCommandOwnershipEffects, withOwnershipErrors, createDocumentOwnershipIds } from './rippleOwnershipContext';
import {preflightArchiveLiveOwnership} from './rippleOwnershipArchive';
import { snapshotOwnershipV2 } from './rippleOwnershipV2Archive';
import { ownershipInput } from './rippleOwnershipV2.fixture';
import { CompletionOwnershipUnknownError } from './rippleOwnershipV2';
import { SequenceError } from './errors';

function registeredCaption() {
  const registered = applySequenceCommand(F0(), { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] });
  const document = applySequenceCommand(registered, { type: 'upgrade-native-speed' });
  validateSequenceDocument(document);
  const ledgers = captionLedgers(document), renderIds = new Set(ledgers.flatMap(l => l.parts.map(p => p.reservedRenderId)));
  expect(ledgers.length).toBeGreaterThan(0);
  expect(ledgers[0]!.parts[0]!.reservedRenderId).toBe(ledgers[0]!.captionId);
  const unadaptedGraph: OwnershipGraphContext = {
    trackIds: document.tracks.map(t => t.id),
    clips: document.clips.map(c => ({ id: c.id, trackId: c.trackId, ...(renderIds.has(c.id) ? { registeredCaptionRender: true } : {}) })),
    captionParts: ledgers.flatMap(l => l.parts.map(p => ({ captionId: l.captionId, partId: p.partId, trackId: l.template.trackId }))),
  };
  const materials: OwnershipMaterial[] = [
    ...document.clips.filter(c => !renderIds.has(c.id)).map(c => ({ binding: { kind: 'clip' as const, clipId: c.id }, trackId: c.trackId, speedAxis: 'fixed' as const, own: false })),
    ...unadaptedGraph.captionParts.map(p => ({ binding: { kind: 'caption-part' as const, captionId: p.captionId, partId: p.partId }, trackId: p.trackId, speedAxis: 'main-offset' as const, own: false })),
  ];
  const root = seedOwnershipV2({ reference: { endFrame: 0, speedAxis: 'fixed' }, materials }, createOwnershipV2IdAllocator({ domainIds: [] }));
  return { document, unadaptedGraph, root, ...collectOwnershipMaterials(document) };
}

it('O4-B01 real registered caption render alias is representable in O1 graph closure', () => {
  const { graph, root, renderIds, unadaptedGraph } = registeredCaption();
  expect(() => validateOwnershipV2References(root, { graph: unadaptedGraph })).not.toThrow();
  expect(() => validateOwnershipV2References(root, { graph, reservedIds: renderIds })).not.toThrow();
});

it('O4-B02 real registered caption render alias is representable in the shared ID inventory', () => {
  const { graph, root, renderIds } = registeredCaption();
  expect(() => createOwnershipV2IdAllocator({ domainIds: renderIds, root, graphs: [graph] })).not.toThrow();
});

it('O4-B03 rejects a render alias owned by a foreign clip or part', () => {
  const { document } = registeredCaption();
  for (const collision of ['v1', captionLedgers(document)[0]!.parts[0]!.partId]) {
    const changed = structuredClone(document);
    captionLedgers(changed)[0]!.captionId = collision;
    expect(() => collectOwnershipMaterials(changed)).toThrow();
  }
});

it('O4-B04 a planned fresh graph identity can be claimed once by snapshot in the shared reservation inventory', () => {
  const { document, graph, renderIds } = registeredCaption();
  const { materials } = collectOwnershipMaterials(document);
  const ids = createOwnershipV2IdAllocator({ domainIds: renderIds, graphs: [graph] });
  const root = seedOwnershipV2({ reference: { endFrame: 0, speedAxis: 'fixed' }, materials }, ids);
  const original = materials.find(m => m.binding.kind === 'clip' && m.binding.clipId === 'v1')!;
  // The command graph allocator has just issued and reserved this concrete ID.
  // All consumed and issued identities must remain reserved throughout planning.
  const saved = { ...original, binding: { kind: 'clip' as const, clipId: 'saved-main' } };
  ids.issueMaterial('saved-main');
  expect(ids.has('saved-main')).toBe(true);
  expect(() => snapshotOwnershipV2({
    completion: root, materials, ownEnds: [], trackIds: ['v'], referenceParticipates: false,
    startFrame: 0, endFrame: 30, savedBindings: [{ from: original.binding, material: saved }],
  }, ids)).not.toThrow();
});

it('O4-B05 real split retains the original recipe and exact source before structural rebinding', () => {
  const before = ownershipInput();
  const after = applySequenceCommand(before, { type: 'split', clipIds: ['v1'], frame: 30 });
  const receipt = ownershipFragments(after);
  expect(receipt).toBeDefined();
  const source = clipOwnershipEffects(before, after, receipt!).find(e => e.kind === 'source' && e.binding?.kind === 'clip' && e.binding.clipId === 'v1');
  expect(source).toMatchObject({
    kind: 'source', sourceStart: { num: 0, den: 1 }, sourceEnd: { num: 4, den: 1 },
    children: [
      { sourceStart: { num: 0, den: 1 }, sourceEnd: { num: 1, den: 1 }, projectedStartFrame: 0, projectedEndFrame: 30 },
      { sourceStart: { num: 1, den: 1 }, sourceEnd: { num: 4, den: 1 }, projectedStartFrame: 30, projectedEndFrame: 120 },
    ],
  });
});

it('O4-B06 registered caption split carries both exact source descendants', () => {
  const { document: before } = registeredCaption();
  const after = applySequenceCommand(before, { type: 'split', clipIds: ['v1'], frame: 30 });
  const effects = captionOwnershipEffects(before, after, ownershipFragments(after)!);
  expect(effects).toHaveLength(1);
  expect(effects[0]).toMatchObject({ kind: 'source', children: [
    { material: { binding: { kind: 'caption-part' } }, sourceStart: { num: 2, den: 3 }, sourceEnd: { num: 1, den: 1 }, projectedStartFrame: 20, projectedEndFrame: 30 },
    { material: { binding: { kind: 'caption-part' } }, sourceStart: { num: 1, den: 1 }, sourceEnd: { num: 8, den: 3 }, projectedStartFrame: 30, projectedEndFrame: 80 },
  ] });
});

it('O4-B07 removed provider explicitly maps surviving caption intent to fixed timeline material', () => {
  const { document: before } = registeredCaption();
  const after = applySequenceCommand(before, { type: 'delete', clipIds: ['a1'], linked: false });
  const effects = captionOwnershipEffects(before, after, ownershipFragments(after)!);
  expect(effects).toEqual([expect.objectContaining({ kind: 'source', children: [expect.objectContaining({
    material: expect.objectContaining({ binding: { kind: 'clip', clipId: 't1' }, speedAxis: 'fixed' }),
    sourceStart: { num: 2, den: 3 }, sourceEnd: { num: 8, den: 3 }, projectedStartFrame: 20, projectedEndFrame: 80,
  })] })]);
});

it('O4-B08 a legal preexisting track/clip namespace alias remains seedable without rewriting payloads', () => {
  const before = F0();
  before.tracks.find(t => t.id === 'v')!.id = 'v1';
  before.clips.find(c => c.id === 'v1')!.trackId = 'v1';
  before.main!.videoTrackId = 'v1';
  validateSequenceDocument(before);
  expect(() => frozenV1Parse(serializeSequence(before))).not.toThrow();
  const cut = applySequenceCommand(before, { type: 'ripple-delete', startFrame: 30, endFrame: 60, preserveTrackIds: ['bgm'] });
  validateSequenceDocument(cut);
  expect(() => frozenV1Parse(serializeSequence(cut))).toThrow();
  expect(serializeSequence(parseSequence(serializeSequence(cut)))).toBe(serializeSequence(cut));
  expect(cut.schemaVersion).toBe(3);
  const bytes = JSON.stringify(cut), { materials } = collectOwnershipMaterials(cut);
  expect(() => seedOwnershipV2({ reference: { trackId: 'v1', endFrame: 90, speedAxis: 'fixed' }, materials }, createOwnershipV2IdAllocator({ domainIds: [] }))).not.toThrow();
  expect(JSON.stringify(cut)).toBe(bytes);
});

it('O4-B09 maps pure ownership refusal into the public domain error without changing targets or notice', () => {
  let caught: unknown;
  try { withOwnershipErrors(() => { throw new CompletionOwnershipUnknownError(['rco-old']); }); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SequenceError);
  expect(caught).toMatchObject({ code: 'COMPLETION_OWNERSHIP_UNKNOWN', targets: ['rco-old'], message: '過去の完成尺の所有元を特定できないため、この役割変更はできません' });
  const other = new Error('unrelated');
  expect(() => withOwnershipErrors(() => { throw other; })).toThrow(other);
});

it.each(['root','scope','entry'].flatMap(domain=>['caption-part-1','speed-fade-1'].map(reserved=>({domain,reserved}))))('O4-B11 real caption/timing producers avoid $domain declaration $reserved', ({domain,reserved}) => {
  const before=ownershipCut();
  if(before.rippleCompletion?.version!==2)throw new Error('missing ownership');
  const entry=before.cutArchive!.entries[0]!;
  if(entry.rippleScope?.version!==2)throw new Error('scope missing');
  const registry=domain==='scope'?entry.rippleScope:before.rippleCompletion;
  if(domain==='entry')entry.id=reserved;
  else {const owner=registry.owners[0]!,old=owner.id;owner.id=reserved;
    const tracks=registry.version===2&&'tracks' in registry?registry.tracks:entry.rippleScope.completion;
    for(const track of tracks)for(const credit of track.credits)if(credit.owner.kind==='known'&&credit.owner.ownerId===old)credit.owner.ownerId=reserved;
  }
  const input=parseSequence(serializeSequence(before));
  const clip=reserved==='caption-part-1'
    ?{id:'new-caption',trackId:'t',name:'字幕',startFrame:0,durationFrames:20,clock:{offset:r(0),rate:r(1),duration:r(20)},content:{kind:'telop' as const,data:{text:'new'}},anchor:{kind:'source' as const,role:'visual' as const,sourceAssetId:'media',clipOccurrenceId:'v1',sourceStart:r(0),sourceEnd:r(2,3)}}
    :{id:'new-fade',trackId:'t',name:'色面',startFrame:20,durationFrames:40,clock:{offset:r(0),rate:r(1),duration:r(40)},content:{kind:'scene-fade' as const,phase:'join' as const,color:'#ffffff'}};
  const next=applySequenceCommand(input,{type:'insert',clips:[clip]});
  expect(serializeSequence(parseSequence(serializeSequence(next)))).toBe(serializeSequence(next));
  if(domain==='root')expect(next.rippleCompletion?.version===2&&next.rippleCompletion.owners.some(o=>o.id===reserved)).toBe(true);
  else if(domain==='entry')expect(next.cutArchive!.entries[0]!.id).toBe(reserved);
  else expect(next.cutArchive!.entries[0]!.rippleScope?.version===2&&next.cutArchive!.entries[0]!.rippleScope.owners.some(o=>o.id===reserved)).toBe(true);
});

it('O4-B10 caption-specific split and merge supply source correspondence and preserve both owned credits', () => {
  const { document: before } = registeredCaption(), initial = collectOwnershipMaterials(before);
  const ids = createOwnershipV2IdAllocator({ domainIds: initial.renderIds, graphs: [initial.graph] });
  const root = seedOwnershipV2({ reference: { endFrame: 120, speedAxis: 'main-offset' }, materials: initial.materials }, ids);
  const splitCommand = { type: 'split-caption' as const, clipId: 't1', frame: 30, leftText: '左', rightText: '右' };
  const split = applySequenceCommand(before, splitCommand);
  const result = applyOwnershipV2(root, { materials: initial.materials, effects: planCommandOwnershipEffects(before, split, root, splitCommand, ownershipFragments(split)), ownEnds: [], materialEdit: true }, ids);
  if (result.completion?.version !== 2) throw new Error('missing ownership output');
  const credits = result.completion.tracks.find(t => t.trackId === 't')!.credits;
  expect(credits.map(c => c.endFrame)).toEqual([30, 80]);
  expect(credits.every(c => c.speedAxis === 'main-offset')).toBe(true);
  const right = split.clips.find(c => c.trackId === 't' && c.startFrame === 30)!;
  const mergeCommand = { type: 'merge-captions' as const, firstClipId: 't1', secondClipId: right.id };
  const merged = applySequenceCommand(split, mergeCommand);
  const combined = applyOwnershipV2(result.completion, { materials: collectOwnershipMaterials(split).materials, effects: planCommandOwnershipEffects(split, merged, result.completion, mergeCommand, ownershipFragments(merged)), ownEnds: [], materialEdit: true }, ids);
  if (combined.completion?.version !== 2) throw new Error('missing merged ownership output');
  const row = combined.completion.tracks.find(t => t.trackId === 't')!;
  expect(row.credits.map(c => c.endFrame)).toEqual([30, 80]);
  expect(new Set(row.credits.map(c => c.owner.kind === 'known' ? c.owner.ownerId : 'opaque')).size).toBe(1);
  expect(row.credits.map(c => c.id)).toEqual(credits.map(c => c.id));
  expect(combined.completion.owners.every(o => o.opaqueGroups.length === 0)).toBe(true);
});

it('O4-B12 real completion2 caption split/merge/delete keeps part credits and history across reload',()=>{
  const registered=registeredCaption().document;
  const before=applySequenceCommand(registered,{type:'ripple-delete',startFrame:90,endFrame:100,preserveTrackIds:['bgm']});
  const split=applySequenceCommand(before,{type:'split-caption',clipId:'t1',frame:30,leftText:'左',rightText:'右'});
  const right=split.clips.find(c=>c.trackId==='t'&&c.startFrame===30)!;
  const merged=parseSequence(serializeSequence(applySequenceCommand(split,{type:'merge-captions',firstClipId:'t1',secondClipId:right.id})));
  if(split.rippleCompletion?.version!==2||merged.rippleCompletion?.version!==2)throw new Error('ownership missing');
  const credits=split.rippleCompletion.tracks.find(t=>t.trackId==='t')!.credits;
  expect(credits.map(c=>c.endFrame)).toEqual([30,80]);
  expect(credits.every(c=>c.speedAxis==='main-offset')).toBe(true);
  const combined=merged.rippleCompletion.tracks.find(t=>t.trackId==='t')!.credits;
  expect(combined.map(c=>c.id)).toEqual(credits.map(c=>c.id));
  expect(new Set(combined.map(c=>c.owner.kind==='known'&&c.owner.ownerId)).size).toBe(1);
  expect(merged.rippleCompletion.owners.filter(o=>o.binding.kind==='caption-part')).toHaveLength(1);
  const deleted=parseSequence(serializeSequence(applySequenceCommand(merged,{type:'delete',clipIds:['t1'],linked:false})));
  if(deleted.rippleCompletion?.version!==2)throw new Error('ownership missing');
  expect(deleted.rippleCompletion.tracks.find(t=>t.trackId==='t')!.credits).toEqual(combined);
  for(const credit of combined){if(credit.owner.kind!=='known')throw new Error('opaque credit');const id=credit.owner.ownerId;expect(deleted.rippleCompletion.owners.find(o=>o.id===id)).toMatchObject({binding:{kind:'history'},opaqueGroups:[]});}
});

it.each(['positive','other-positive','zero','declaration','live-zero'] as const)('O4-F6 immutable-before saved opaque %s reaches restore-live role preflight',mode=>{
  const input=mode==='other-positive'?applySequenceCommand(ownershipCut(),{type:'ripple-delete',startFrame:70,endFrame:80,preserveTrackIds:['bgm']}):ownershipCut();if(input.rippleCompletion?.version!==2)throw new Error('root missing');
  const root=input.rippleCompletion,entry=input.cutArchive!.entries[0]!;if(entry.rippleScope?.version!==2)throw new Error('scope missing');
  root.opaqueGroups.push({id:'rcg-saved-only'});const live=root.owners.find(o=>o.binding.kind==='clip'&&o.binding.clipId==='a1')!;live.opaqueGroups.push('rcg-saved-only');
  if(mode!=='declaration'&&mode!=='live-zero'){
    const sourceEntry=mode==='other-positive'?input.cutArchive!.entries[1]!:entry;if(sourceEntry.rippleScope?.version!==2)throw new Error('scope missing');
    const saved=sourceEntry.rippleScope.completion.find(t=>t.trackId==='a')!.credits[0]!;saved.owner={kind:'opaque',groupId:'rcg-saved-only'};saved.floorFrames=mode==='zero'?0:Math.min(30,sourceEntry.durationFrames);
  }
  if(mode==='live-zero')root.tracks.find(t=>t.trackId==='a')!.credits.push({id:'rcc-live-zero',endFrame:0,speedAxis:'main-offset',owner:{kind:'opaque',groupId:'rcg-saved-only'}});
  validateSequenceDocument(input);expect(()=>parseSequence(serializeSequence(input))).not.toThrow();const bytes=serializeSequence(input);
  // A real structural command produces the unselected surviving audio role
  // change. This is a boundary proof, not a claimed public restore counterexample.
  const graph={...input,schemaVersion:2 as const,rippleCompletion:undefined,cutArchive:undefined};
  const candidate=applySequenceCommand(graph,{type:'delete',clipIds:['v1'],linked:false});
  expect(input.clips.find(c=>c.id==='a1')!.speed?.kind).toBe('main-audio');expect(candidate.clips.find(c=>c.id==='a1')!.speed?.kind).toBe('independent-audio');
  expect(candidate.cutArchive).toBeUndefined(); // the consumed entry is absent after planning
  const run=()=>withOwnershipErrors(()=>preflightArchiveLiveOwnership(input,candidate,{type:'restore-cut',entryId:entry.id},root,createDocumentOwnershipIds(input)));
  if(mode==='positive'||mode==='other-positive'||mode==='live-zero')expect(run).toThrow(expect.objectContaining({code:'COMPLETION_OWNERSHIP_UNKNOWN',targets:expect.arrayContaining([live.id])}));
  else {const result=run();expect(result.owners.find(o=>o.id===live.id)!.opaqueGroups).toEqual(['rcg-saved-only']);expect(result.tracks.find(t=>t.trackId==='a')!.credits.filter(c=>c.owner.kind==='known'&&c.owner.ownerId===live.id).map(c=>c.speedAxis)).toEqual(['fixed']);}
  expect(serializeSequence(input)).toBe(bytes);
});
