import { SequenceError } from './errors';
import type { CompletionV2Wire, OwnershipGraphContext, ScopeV2Wire } from './rippleOwnershipV2Wire';
import { ownershipDomainOccupancy } from './rippleOwnershipV2Wire';

export type OwnershipV2EntityKind = 'owner' | 'credit' | 'group' | 'clock';
export interface OwnershipV2IdAllocator {
  fresh(kind: OwnershipV2EntityKind): string;
  /** Reserve a genuinely new declaration. Consumed declarations remain reserved. */
  reserve(id: string): void;
  has(id: string): boolean;
  /** A command's new graph identity is reserved immediately, before O3 consumes
   * the material declaration. This capability never enters a document. */
  issueMaterial(id: string): void;
  /** Consume a planned graph declaration once, or reserve a new literal input.
   * Ordinary reservations and ownership entities cannot be claimed as material. */
  claimFreshMaterial(id: string): void;
}
export interface OwnershipV2IdInventory {
  /** Namespace-validated raw union of remaining existing declarations, including
   * assets, entries and consumed IDs. Array duplicates are still invalid. */
  domainIds: readonly string[];
  root?: CompletionV2Wire;
  /** Every saved entry and every remnant, never only the selected entry. */
  scopes?: readonly ScopeV2Wire[];
  graphs?: readonly OwnershipGraphContext[];
}
const prefixes: Record<OwnershipV2EntityKind, string> = { owner: 'rco-', credit: 'rcc-', group: 'rcg-', clock: 'rck-' };
const fail = (): never => { throw new SequenceError('INVALID_DOCUMENT', '所有IDの重複または採番失敗です'); };

/** Walks only declared entity slots. Historical provider/evaluation/source strings
 * and reference slots are deliberately not part of the global entity namespace. */
export function createOwnershipV2IdAllocator(
  inventory: OwnershipV2IdInventory,
  factory?: (kind: OwnershipV2EntityKind, attempt: number) => string,
  maxAttempts = 256,
): OwnershipV2IdAllocator {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 65536) fail();
  const reserved = new Set<string>();
  const pendingMaterials = new Set<string>();
  const reserve = (id: string): void => { if (typeof id !== 'string' || !id.length || reserved.has(id)) fail(); reserved.add(id); };
  ownershipDomainOccupancy(inventory.graphs ?? [], inventory.domainIds).forEach(reserve);
  if (inventory.root) {
    inventory.root.opaqueGroups.forEach(g => reserve(g.id));
    inventory.root.owners.forEach(o => reserve(o.id));
    inventory.root.tracks.forEach(t => t.credits.forEach(c => reserve(c.id)));
  }
  for (const scope of inventory.scopes ?? []) {
    scope.owners.forEach(o => reserve(o.id));
    scope.completion.forEach(t => t.credits.forEach(c => reserve(c.id)));
    scope.clocks.forEach(c => reserve(c.id));
  }
  let serial = 0n;
  return {
    reserve, has: id => reserved.has(id),
    issueMaterial(id) { reserve(id); pendingMaterials.add(id); },
    claimFreshMaterial(id) {
      if (pendingMaterials.delete(id)) return;
      reserve(id);
    },
    fresh(kind) {
      // Default candidates are monotone and distinct. Finite occupancy implies
      // a free ID; a retry budget belongs only to arbitrary custom factories.
      if (!factory) {
        let id: string;
        do { id = `${prefixes[kind]}${++serial}`; } while (reserved.has(id));
        reserve(id); return id;
      }
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const id = factory(kind, attempt);
        if (typeof id !== 'string' || !id.startsWith(prefixes[kind]) || id.length === prefixes[kind].length || reserved.has(id)) continue;
        reserve(id); return id;
      }
      return fail();
    },
  };
}
