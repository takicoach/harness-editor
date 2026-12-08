import { applySequenceCommand } from './commands';
import type { SequenceDocument } from './model';
import { rational as r } from './time';
import { F0, F7, scopedCut } from './rippleScope.fixture';

/** O0 test-only, self-authored synthetic inputs. No production v2 adapter or oracle algorithm. */
export function ownershipInput(): SequenceDocument {
  const d = F0();
  d.id = 'ownership-v2';
  d.clips = d.clips.filter(c => c.trackId !== 't');
  const music = d.clips.find(c => c.id === 'music')!;
  music.durationFrames = 20;
  music.clock.duration = r(20);
  // Nontrivial clocks/settings catch accidental resampling or payload replacement.
  const audio = d.clips.find(c => c.id === 'a1')!;
  audio.clock = { offset: r(-3), rate: r(2), duration: r(400) };
  if (audio.content.kind !== 'audio') throw new Error('synthetic audio missing');
  audio.content.settings = { gainDb: -3, muted: false, fadeInFrames: 4, fadeOutFrames: 7 };
  let next = applySequenceCommand(d, { type: 'register-native-speed', groupId: 'g', mainClipIds: ['v1'], mainAudioBindings: [{ audioClipId: 'a1', providerId: 'v1' }] });
  next = applySequenceCommand(next, { type: 'upgrade-native-speed' });
  return applySequenceCommand(next, { type: 'upgrade-native-speed-operations' });
}
export function ownershipCut(): SequenceDocument {
  return scopedCut(ownershipInput(), 30, 60, ['bgm']);
}
export function ownershipMoved(which: 'whole' | 'right', d: SequenceDocument = ownershipCut()): SequenceDocument {
  const audio = d.clips.filter(c => c.trackId === 'a' && (which === 'whole' || c.startFrame === 30));
  if (audio.length !== (which === 'whole' ? 2 : 1)) throw new Error('synthetic split audio missing');
  return applySequenceCommand(d, { type: 'move', clipIds: audio.map(c => c.id), deltaFrames: 30, linked: false });
}
export const signedOwnershipInput = F7;
/** Legal existing-command bases for §8.5; the tiny main is NOT made zero-length. */
export function historicalZeroMainInput(gap = false): SequenceDocument {
  const d = F0(); d.id = gap ? 'ownership-zero-main-gap' : 'ownership-zero-main-tail';
  d.fps = r(1); d.sequenceEndFrame = gap ? 80 : 60;
  d.assets[0]!.streams.forEach(stream => { stream.duration = r(1000); });
  d.tracks.push({ id: 'protected-support', kind: 'audio', name: '固定の完成尺', enabled: true });
  const main = structuredClone(d.clips.find(c => c.id === 'v1')!);
  main.durationFrames = 1; main.clock = { offset: r(0), rate: r(1), duration: r(1) }; delete main.linkGroupId;
  const outside = structuredClone(main); outside.id = 'outside'; outside.startFrame = 120; outside.durationFrames = 120; outside.clock.duration = r(120);
  if (outside.content.kind !== 'video') throw new Error('synthetic main missing');
  outside.content.sourceIn = r(120);
  const support = F0().clips.find(c => c.id === 'music')!;
  support.id = 'support'; support.trackId = 'protected-support'; support.durationFrames = 20; support.clock.duration = r(20);
  d.clips = [main, outside, support];
  if (gap) {
    const second = structuredClone(main); second.id = 'main-B'; second.startFrame = 60; second.durationFrames = 20; second.clock.duration = r(20);
    if (second.content.kind !== 'video') throw new Error('synthetic main B missing');
    second.content.sourceIn = r(60); d.clips.push(second);
  } else {
    const tail = F0().clips.find(c => c.id === 'music')!;
    tail.startFrame = 1; tail.durationFrames = 59; tail.clock = { offset: r(0), rate: r(1), duration: r(59) };
    d.clips.push(tail);
  }
  let next = applySequenceCommand(d, { type: 'register-native-speed', groupId: 'g', mainClipIds: gap ? ['v1', 'main-B', 'outside'] : ['v1', 'outside'], mainAudioBindings: [] });
  next = applySequenceCommand(next, { type: 'upgrade-native-speed' });
  return applySequenceCommand(next, { type: 'upgrade-native-speed-operations' });
}

// These are literal design expectations, NOT values calculated by a product helper.
// IDs below are symbolic identity slots; generated IDs are matched by explicit binding/source order.
export const ROLE_ORACLE = [
  { id: 'cut', left: ['main-offset', 30], right: ['main-offset', 90], reference: 90, end: 90 },
  { id: 'right-move', left: ['main-offset', 30], right: ['fixed', 120], reference: 90, end: 120 },
  { id: 'right-global2', left: ['main-offset', -15], right: ['fixed', 120], reference: 45, end: 120 },
  { id: 'right-global-half', left: ['main-offset', 120], right: ['fixed', 120], reference: 180, end: 180 },
  { id: 'whole-move', left: ['fixed', 60], right: ['fixed', 120], reference: 90, end: 120 },
  { id: 'whole-global2', left: ['fixed', 60], right: ['fixed', 120], reference: 45, end: 120 },
  { id: 'whole-global-half', left: ['fixed', 60], right: ['fixed', 120], reference: 180, end: 180 },
] as const;
export const ROLE_CHAIN_ORACLE = [
  { rate: [2, 1], left: [['main-offset', -35], ['main-offset', -15]], right: { binding: 'history', axis: 'fixed', floor: 120 }, previousCutHistory: ['main-offset', -15], reference: 45, end: 120 },
  { rate: [1, 2], left: [['main-offset', 100], ['main-offset', 120]], right: { binding: 'history', axis: 'fixed', floor: 120 }, previousCutHistory: ['main-offset', 120], reference: 180, end: 180 },
] as const;
/** §1 full literal completion at cut30..60. Clip bindings name the real synthetic command output.
 * The ownership IDs are independent oracle symbols, not an assumed allocator output order. */
export const CUT_COMPLETION_WIRE = {
  version: 2, reference: { trackId: 'v', endFrame: 90, speedAxis: 'main-offset' }, opaqueGroups: [],
  owners: [
    { id: 'rco-vL', binding: { kind: 'clip', clipId: 'v1' }, opaqueGroups: [] },
    { id: 'rco-vR', binding: { kind: 'clip', clipId: 'clip-1' }, opaqueGroups: [] },
    { id: 'rco-aL', binding: { kind: 'clip', clipId: 'a1' }, opaqueGroups: [] },
    { id: 'rco-aR', binding: { kind: 'clip', clipId: 'clip-3' }, opaqueGroups: [] },
    { id: 'rco-bgm', binding: { kind: 'clip', clipId: 'music' }, opaqueGroups: [] },
    { id: 'rco-v-cut', binding: { kind: 'history' }, opaqueGroups: [] },
    { id: 'rco-a-cut', binding: { kind: 'history' }, opaqueGroups: [] },
  ],
  tracks: [
    { trackId: 'v', credits: [
      { id: 'rcc-vL', endFrame: 30, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-vL' } },
      { id: 'rcc-vR', endFrame: 90, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-vR' } },
      { id: 'rcc-v-cut', endFrame: 30, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-v-cut' } },
    ] },
    { trackId: 'a', credits: [
      { id: 'rcc-aL', endFrame: 30, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-aL' } },
      { id: 'rcc-aR', endFrame: 90, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-aR' } },
      { id: 'rcc-a-cut', endFrame: 30, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-a-cut' } },
    ] },
    { trackId: 'bgm', credits: [{ id: 'rcc-bgm', endFrame: 20, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-bgm' } }] },
  ],
} as const;
export const MIXED_AUDIO_OWNER_ORACLE = [
  { state: 'move', owner: 'rco-aL', credit: 'rcc-aL', binding: { kind: 'clip', clipId: 'a1' }, axis: 'main-offset', floor: 30, coverage: [] },
  { state: 'move', owner: 'rco-aR', credit: 'rcc-aR', binding: { kind: 'clip', clipId: 'clip-3' }, axis: 'fixed', floor: 120, coverage: [] },
  { state: 'global2', owner: 'rco-aL', credit: 'rcc-aL', binding: { kind: 'clip', clipId: 'a1' }, axis: 'main-offset', floor: -15, coverage: [] },
  { state: 'global2', owner: 'rco-aR', credit: 'rcc-aR', binding: { kind: 'clip', clipId: 'clip-3' }, axis: 'fixed', floor: 120, coverage: [] },
  { state: 'global-half', owner: 'rco-aL', credit: 'rcc-aL', binding: { kind: 'clip', clipId: 'a1' }, axis: 'main-offset', floor: 120, coverage: [] },
  { state: 'global-half', owner: 'rco-aR', credit: 'rcc-aR', binding: { kind: 'clip', clipId: 'clip-3' }, axis: 'fixed', floor: 120, coverage: [] },
] as const;
/** The removed [30,60) source child legitimately owns history30 after the cut.
 * No old aggregate main90/120 is cloned as a synthetic history. */
export const CUT_SOURCE_CORRESPONDENCE = [
  { source: [0, 30], after: [0, 30], owner: 'rco-aL', credit: 'rcc-aL', axis: 'main-offset', floorBeforeCut: 30, floorAfterCut: 30, inheritedOwner: true, inheritedCredit: false },
  { source: [30, 60], after: null, owner: 'rco-a-cut', credit: 'rcc-a-cut', axis: 'main-offset', floorBeforeCut: 60, floorAfterCut: 30, inheritedOwner: false, inheritedCredit: false },
  { source: [60, 120], after: [30, 90], owner: 'rco-aR', credit: 'rcc-aR', axis: 'main-offset', floorBeforeCut: 120, floorAfterCut: 90, inheritedOwner: false, inheritedCredit: true },
] as const;
/** §4 parent [0,90), source ordered children [0,30),[30,90). null means absence. */
export const SPLIT_ORACLE = [
  { floor: 90, left: 30, right: 90, inheritedCredit: 'right' },
  { floor: 20, left: 20, right: null, inheritedCredit: 'left' },
  { floor: 120, left: 30, right: 120, inheritedCredit: 'right' },
  { floor: 30, left: 30, right: null, inheritedCredit: 'left' },
  { floor: 0, left: 0, right: null, inheritedCredit: 'left' },
  { floor: -4, left: -4, right: null, inheritedCredit: 'left' },
] as const;
export const CAPTION_ORACLE = [
  { id: 'detach', before: { binding: ['C', 'p'], axis: 'main-offset', floor: 90 }, after: { binding: ['timeline'], axis: 'fixed', floor: 90 }, afterGlobal2: 90, history: false },
  { id: 'latent-F3', parentFloor: 3, boundaries: [2, 2, 3], latent: null, visible: 3, inheritedCredit: 'visible', deleteVisibleHistory: 3, laterLatent: null },
  { id: 'latent-F2', parentFloor: 2, boundaries: [2, 2, 3], latent: 2, visible: null, inheritedCredit: 'latent', deleteVisibleHistory: null, laterLatent: 'saved-F2-plus-document-main-delta' },
  { id: 'latent-absent', parentFloor: null, boundaries: [2, 2, 3], latent: null, visible: null, inheritedCredit: null, deleteVisibleHistory: null, laterLatent: null },
  { id: 'two-provider', owners: ['part-A', 'part-B'], before: ['main-offset', 'main-offset'], after: ['fixed', 'main-offset'], referenceAxis: 'main-offset', coverage: [[], []] },
  { id: 'caption-remap', before: ['caption-old', 'part-p'], after: ['caption-new', 'part-p'], owner: 'rco-caption', credit: 'rcc-caption', floor: 90, coverage: ['rcg-old'] },
] as const;
/** coverage never vanishes because a known credit was added. */
export const OPAQUE_ORACLE = [
  { id: 'old-C-known80', binding: 'C', coverage: ['G'], opaque: 90, known: 80, axis: 'fixed', register: 'COMPLETION_OWNERSHIP_UNKNOWN' },
  { id: 'new-N-known80', binding: 'N', coverage: [], opaque: 90, known: 80, axis: 'fixed', register: 'allow-main80' },
  { id: 'C-split-delete-register', binding: 'C-right', coverage: ['G'], opaque: 90, known: null, axis: 'fixed', register: 'COMPLETION_OWNERSHIP_UNKNOWN' },
  { id: 'N-C-merge-register', binding: 'merged', coverage: ['G'], opaque: 90, known: 80, axis: 'fixed', register: 'COMPLETION_OWNERSHIP_UNKNOWN' },
  { id: 'audio2-delete-side-effect', binding: 'surviving-audio', coverage: ['G'], opaque: 90, known: null, axis: 'main-offset', register: 'COMPLETION_OWNERSHIP_UNKNOWN' },
  { id: 'live-opaque-zero', binding: 'C', coverage: ['G'], opaque: 0, known: null, axis: 'fixed', register: 'COMPLETION_OWNERSHIP_UNKNOWN' },
  { id: 'saved-K0-only', binding: 'C', coverage: ['G'], opaque: null, known: null, axis: 'fixed', register: 'allow-no-active-group' },
] as const;
/** Save/reload wire contrasts: same opaque G90, oldC80 refuses, newN80 allows. */
export const OLD_C_COMPLETION_WIRE = {
  version: 2, reference: { endFrame: 0, speedAxis: 'fixed' }, opaqueGroups: [{ id: 'rcg-G' }],
  owners: [
    { id: 'rco-C', binding: { kind: 'clip', clipId: 'C' }, opaqueGroups: ['rcg-G'] },
    { id: 'rco-history-G', binding: { kind: 'history' }, opaqueGroups: ['rcg-G'] },
  ],
  tracks: [{ trackId: 'a', credits: [
    { id: 'rcc-opaque', endFrame: 90, speedAxis: 'fixed', owner: { kind: 'opaque', groupId: 'rcg-G' } },
    { id: 'rcc-C80', endFrame: 80, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-C' } },
  ] }],
} as const;
export const NEW_N_COMPLETION_WIRE = {
  version: 2, reference: { endFrame: 0, speedAxis: 'fixed' }, opaqueGroups: [{ id: 'rcg-G' }],
  owners: [
    { id: 'rco-C', binding: { kind: 'clip', clipId: 'C' }, opaqueGroups: ['rcg-G'] },
    { id: 'rco-N', binding: { kind: 'clip', clipId: 'N' }, opaqueGroups: [] },
    { id: 'rco-history-G', binding: { kind: 'history' }, opaqueGroups: ['rcg-G'] },
  ],
  tracks: [{ trackId: 'a', credits: [
    { id: 'rcc-opaque', endFrame: 90, speedAxis: 'fixed', owner: { kind: 'opaque', groupId: 'rcg-G' } },
    { id: 'rcc-N80', endFrame: 80, speedAxis: 'fixed', owner: { kind: 'known', ownerId: 'rco-N' } },
  ] }],
} as const;
/** §8: independent expected endpoints and differences, never recomputed from fragment clipmax. */
export const CLOCK_ORACLE = [
  { id: 'whole', origin: 0, duration: 60, K: 60, q2: [0, 45, 45], half: [0, 90, 90] },
  { id: 'head', origin: 0, duration: 30, K: 30, q2: [0, 15, 15], half: [0, 60, 60] },
  { id: 'tail-no-main', origin: 30, duration: 30, K: 30, q2: [15, 45, 30], half: [60, 90, 30] },
  { id: 'partial', origin: 10, duration: 30, K: 30, q2: [5, 25, 20], half: [20, 70, 50] },
  { id: 'left-remnant', origin: 0, duration: 10, K: 10, q2: [0, 5, 5], half: [0, 20, 20] },
  { id: 'right-remnant', origin: 40, duration: 20, K: 20, q2: [25, 45, 20], half: [70, 90, 20] },
  { id: 'K0', origin: 10, duration: 30, K: 0, q2: [5, 5, 0], half: [20, 20, 0] },
] as const;
export const CANONICAL_EMPTY_ORACLE = [
  { id: 'whole', clockId: 'rck-c', origin: 0, duration: 60, q2: 45, half: 90, fixed: 60 },
  { id: 'partial', clockId: 'rck-cM', origin: 10, duration: 30, q2: 20, half: 50, fixed: 30 },
  { id: 'left', clockId: 'rck-c', origin: 0, duration: 10, q2: 5, half: 20, fixed: 10 },
  { id: 'right', clockId: 'rck-cR', origin: 40, duration: 20, q2: 20, half: 20, fixed: 20 },
] as const;
export const ZERO_MAIN_ORACLE = [
  { id: 'tail-only', range: [1, 60], points: [0, 59], canonical: 59, Kp: 59, outputMain: null, result: 'success' },
  { id: 'tail-partial', range: [10, 40], points: [9, 39], canonical: 30, Kp: 30, outputMain: null, result: 'success' },
  { id: 'main-only', range: [0, 1], points: [0, 0], canonical: 0, Kp: 0, outputMain: 0, result: 'reject-canonical' },
  { id: 'main-partial', range: [0, 30], points: [0, 29], canonical: 29, Kp: 29, outputMain: 0, result: 'reject-materialization' },
  { id: 'whole', range: [0, 60], points: [0, 59], canonical: 59, Kp: 59, outputMain: 0, result: 'reject-materialization' },
] as const;
export const GAP_ORACLE = [
  { id: 'gap-only', range: [1, 60], canonical: 59, Kp: 59, mainA: null, mainB: null, result: 'success' },
  { id: 'gap-and-B', range: [1, 80], canonical: 64, Kp: 64, mainA: null, mainB: 5, result: 'success' },
  { id: 'A-and-gap', range: [0, 60], canonical: 59, Kp: 59, mainA: 0, mainB: null, result: 'reject-materialization' },
  { id: 'whole', range: [0, 80], canonical: 64, Kp: 64, mainA: 0, mainB: 5, result: 'reject-materialization' },
] as const;
export const CLOCK_CONTRAST_ORACLE = [
  { id: 'gap20-30', rate: [2, 1], points: [10, 20], Kp: 10 },
  { id: 'tail50-60', rate: [2, 1], points: [30, 40], Kp: 10 },
  { id: 'saved-override1-whole', rate: [2, 1], points: [0, 60], Kp: 60 },
  { id: 'saved-no-override-whole', rate: [2, 1], points: [0, 45], Kp: 45 },
  { id: 'same-q0', rate: [1, 1], points: [0, 60], Kp: 60 },
  { id: 'zero-main-saved-override1', rate: [4, 1], points: [0, 60], Kp: 60 },
  { id: 'zero-main-fixed-tail', rate: [4, 1], points: [1, 60], Kp: 59 },
] as const;
/** A complete literal historical clock; provider strings form a local namespace. */
export const MAIN30_CLOCK = {
  id: 'rck-c', extentFrames: 60,
  input: {
    document: { version: 2, family: 'native-exact-v1', groupId: 'g', originFrame: 0, fpsBasis: { num: 30, den: 1 }, globalRate: { num: 1, den: 1 }, sequenceEndBasis: { kind: 'main-offset', offsetFrames: 30 } },
    providers: [{ id: 'historical-main', basis: { kind: 'main', groupId: 'g', order: 0, span: { num: 30, den: 1 }, source: { assetId: 'historical-media', streamIndex: 0, sourceStart: { num: 0, den: 1 }, sourceEnd: { num: 1, den: 1 } }, clock: { offset: { num: 0, den: 1 }, slope: { num: 1, den: 1 }, duration: { num: 30, den: 1 } } } }],
  },
} as const;
export const MAIN1_TAIL_CLOCK = {
  id: 'rck-tiny', extentFrames: 60,
  input: {
    document: { version: 2, family: 'native-exact-v1', groupId: 'g', originFrame: 0, fpsBasis: { num: 1, den: 1 }, globalRate: { num: 1, den: 1 }, sequenceEndBasis: { kind: 'main-offset', offsetFrames: 59 } },
    providers: [{ id: 'main-A', basis: { kind: 'main', groupId: 'g', order: 0, span: { num: 1, den: 1 }, source: { assetId: 'historical-media', streamIndex: 0, sourceStart: { num: 0, den: 1 }, sourceEnd: { num: 1, den: 1 } }, clock: { offset: { num: 0, den: 1 }, slope: { num: 1, den: 1 }, duration: { num: 1, den: 1 } } } }],
  },
} as const;
export const MAIN1_GAP59_MAIN20_CLOCK = {
  id: 'rck-gap', extentFrames: 80,
  input: {
    document: { version: 2, family: 'native-exact-v1', groupId: 'g', originFrame: 0, fpsBasis: { num: 1, den: 1 }, globalRate: { num: 1, den: 1 }, sequenceEndBasis: { kind: 'main-offset', offsetFrames: 0 } },
    providers: [
      { id: 'main-A', basis: { kind: 'main', groupId: 'g', order: 0, span: { num: 1, den: 1 }, source: { assetId: 'historical-media', streamIndex: 0, sourceStart: { num: 0, den: 1 }, sourceEnd: { num: 1, den: 1 } }, clock: { offset: { num: 0, den: 1 }, slope: { num: 1, den: 1 }, duration: { num: 1, den: 1 } } } },
      { id: 'main-B', basis: { kind: 'main', groupId: 'g', order: 1, span: { num: 20, den: 1 }, runHead: { phase: { num: 1, den: 1 }, gapFrames: 59 }, source: { assetId: 'historical-media', streamIndex: 0, sourceStart: { num: 60, den: 1 }, sourceEnd: { num: 80, den: 1 } }, clock: { offset: { num: 0, den: 1 }, slope: { num: 1, den: 1 }, duration: { num: 20, den: 1 } } } },
    ],
  },
} as const;
/** §8.4 reference protected/nonparticipating, main30 + own60, zero ordinary credits. */
export const EMPTY_SCOPE_WIRE = {
  version: 2, trackIds: ['V1', 'V2'], referenceParticipates: false,
  canonicalProjection: { kind: 'main-clock', clockId: 'rck-c', originFrame: 0 },
  reference: { floorFrames: 0, speedAxis: 'fixed', projection: { kind: 'fixed' } },
  owners: [
    { id: 'rco-main', binding: { kind: 'clip', clipId: 'saved-main' }, opaqueGroups: [] },
    { id: 'rco-own', binding: { kind: 'clip', clipId: 'saved-own' }, opaqueGroups: [] },
  ],
  completion: [], clocks: [MAIN30_CLOCK],
} as const;
export const FIXED_EMPTY_SCOPE_WIRE = {
  version: 2, trackIds: ['V2'], referenceParticipates: false,
  canonicalProjection: { kind: 'fixed' },
  reference: { floorFrames: 0, speedAxis: 'fixed', projection: { kind: 'fixed' } },
  owners: [{ id: 'rco-fixed-own', binding: { kind: 'clip', clipId: 'saved-fixed-own' }, opaqueGroups: [] }],
  completion: [], clocks: [],
} as const;
/** Identity-specific mutations only; these describe invalid inputs for O1, not a parser. */
export function invalidCanonicalScopes(): { id: string; wire: unknown; duration: number }[] {
  const base = () => JSON.parse(JSON.stringify(EMPTY_SCOPE_WIRE));
  const missing = base(); delete missing.canonicalProjection;
  const multiple = base(); multiple.clocks.push({ ...multiple.clocks[0], id: 'rck-second' });
  const fixedClock = base(); fixedClock.canonicalProjection = { kind: 'fixed' };
  const noClock = base(); noClock.clocks = [];
  const unknown = base(); unknown.canonicalProjection.clockId = 'rck-unknown';
  const origin = base(); origin.referenceParticipates = true; origin.reference = { floorFrames: 10, speedAxis: 'main-offset', projection: { kind: 'main-clock', clockId: 'rck-c', originFrame: 1 } };
  const extent = base(); extent.canonicalProjection.originFrame = 1;
  const creditOrigin = base(); creditOrigin.owners.push({ id: 'rco-history', binding: { kind: 'history' }, opaqueGroups: [] });
  creditOrigin.completion = [{ trackId: 'V1', credits: [{ id: 'rcc-history', floorFrames: 10, speedAxis: 'main-offset', owner: { kind: 'known', ownerId: 'rco-history' }, projection: { kind: 'main-clock', clockId: 'rck-c', originFrame: 1 } }] }];
  return [
    { id: 'missing-canonical', wire: missing, duration: 60 },
    { id: 'multiple-clocks', wire: multiple, duration: 60 },
    { id: 'fixed-plus-clock', wire: fixedClock, duration: 60 },
    { id: 'clock-missing', wire: noClock, duration: 60 },
    { id: 'unknown-clock', wire: unknown, duration: 60 },
    { id: 'reference-origin-mismatch', wire: origin, duration: 30 },
    { id: 'credit-origin-mismatch', wire: creditOrigin, duration: 30 },
    { id: 'extent-exceeded', wire: extent, duration: 60 },
  ];
}
/** §9 saved parent [30,60), restoring its local [10,20): right origin20. */
export const ID_ORACLE = {
  live: { owner: 'rco-live', credit: 'rcc-live' },
  snapshot: { owner: 'rco-saved', credit: 'rcc-a', clock: 'rck-c', coverage: ['rcg-G'] },
  restored: { owner: 'rco-restored', credit: 'rcc-r', clock: 'rck-cM', origin: 10, coverage: ['rcg-G'] },
  left: { owner: 'rco-saved', credit: 'rcc-a', clock: 'rck-c', origin: 0, coverage: ['rcg-G'] },
  right: { owner: 'rco-right', credit: 'rcc-b', clock: 'rck-cR', origin: 20, coverage: ['rcg-G'] },
  localProviderUnchanged: 'historical-main', localEvaluationOwnerUnchanged: 'historical-main',
  captionBindingMap: { 'caption-old/part-p': 'caption-new/part-p' },
  reverseOrderMeaningMap: { 'rco-right-second': 'rco-right', 'rcc-right-second': 'rcc-b', 'rck-right-second': 'rck-cR' },
  reserveEvenIfConsumed: ['rco-saved', 'rcc-a', 'rck-c'],
  collisionSlots: ['clip', 'track', 'asset', 'caption', 'part', 'entry', 'owner', 'credit', 'group', 'clock'],
} as const;
export const BOUNDARY_ORACLE = [
  { id: 'strict-equal', F: 30, P: 30, D: 20, expected: 30 },
  { id: 'strict-after', F: 31, P: 30, D: 20, expected: 51 },
  { id: 'signed-cut', F: -4, start: 0, end: 1, expected: -4 },
  { id: 'signed-main-delta', F: -4, delta: 79, expected: 75 },
  { id: 'fixed-main-delta', F: 120, delta: -45, expected: 120 },
  { id: 'different-P-I-D-canonical', F: 31, P: 30, I: 80, D: 10, canonical: 20, Kp: 5, shifted: 41, restored: 85 },
  { id: 'K0-absence', K: 0, I: 80, newCredit: null },
  { id: 'Kp0-absence', K: 1, Kp: 0, I: 80, newCredit: null },
  { id: 'protected-bgm', owner: 'rco-bgm', credit: 'rcc-bgm', F: 20, axis: 'fixed', delta: -45, expected: 20, binding: 'music', coverage: [] },
  { id: 'own-signed-last-delete', ordinary: -4, ownEnd: 10, E: 10, delete: 'reject-negative-E' },
  { id: 'own-zero-last-delete', ordinary: 0, ownEnd: 10, E: 10, delete: 'allow-E0' },
  { id: 'normal-to-own', previousOwner: 'rco-normal', historyCredit: ['main-offset', 90], newOwnCredit: null, coverage: ['rcg-G'] },
  { id: 'own-unregister', historyCredit: ['main-offset', 90], liveCredit: null, explicitGrowEnd: 120, newCredit: ['fixed', 120] },
] as const;

/** Conversion ledger. O0 does not count these unexecuted v2 contracts as PASS. */
export const V2_PENDING = [
  { id: 'root-scope-closed-codec', owner: 'O1', tables: ['CUT_COMPLETION_WIRE', 'OLD_C_COMPLETION_WIRE', 'NEW_N_COMPLETION_WIRE', 'EMPTY_SCOPE_WIRE', 'FIXED_EMPTY_SCOPE_WIRE', 'invalidCanonicalScopes'] },
  { id: 'owner-credit-distribution-role-chain', owner: 'O2', tables: ['ROLE_ORACLE', 'MIXED_AUDIO_OWNER_ORACLE', 'CUT_SOURCE_CORRESPONDENCE', 'ROLE_CHAIN_ORACLE', 'SPLIT_ORACLE'] },
  { id: 'caption-explicit-events', owner: 'O2', tables: ['CAPTION_ORACLE'] },
  { id: 'opaque-C-N-save-reload-refusal', owner: 'O2', tables: ['OPAQUE_ORACLE'] },
  { id: 'canonical-restriction-clock-zero-main', owner: 'O3', tables: ['MAIN30_CLOCK', 'MAIN1_TAIL_CLOCK', 'MAIN1_GAP59_MAIN20_CLOCK', 'CLOCK_ORACLE', 'CANONICAL_EMPTY_ORACLE', 'ZERO_MAIN_ORACLE', 'GAP_ORACLE', 'CLOCK_CONTRAST_ORACLE'] },
  { id: 'archive-all-ID-reservation-remap', owner: 'O3', tables: ['ID_ORACLE'] },
  { id: 'strict-signed-own-protected', owner: 'O2/O3', tables: ['BOUNDARY_ORACLE'] },
  { id: 'actual-command-HTTP-session-store-UI-preview-apply', owner: 'O4/O5', tables: ['all'] },
] as const;
