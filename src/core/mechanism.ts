// Ripple Phase 4C mechanism: TypeScript mirror of contract/src/lib.rs.
//
// Every rule here has a counterpart in the contract, checked in the same order so
// that the first error reported is the same error code. The contract is
// authoritative; this module only proposes and pre-validates coalitions.
// Equivalence is tested in src/core/equivalence.test.ts (TypeScript side) and
// contract/src/equivalence.rs (Rust side) over a shared generated fixture.

import { commitmentId } from "./ids";

export const LIMITS = Object.freeze({
  maxCoalition: 12,
  maxNodes: 16,
  maxChildren: 8,
  maxDepth: 4,
  maxRefs: 8,
  maxFunding: 4,
  maxGroupMembers: 16,
  maxExpirySeconds: 30n * 24n * 60n * 60n,
  maxAmount: 2n ** 63n - 1n,
  /** Discovery bound: candidate additions considered exhaustively. */
  maxCandidates: 16,
});

const I128_MAX = 2n ** 127n - 1n;
const I128_MIN = -(2n ** 127n);

/** Contract error codes (contract/src/lib.rs `Error`). */
export enum ContractError {
  InvalidAmount = 1,
  InvalidExpiry = 2,
  ExpiryTooFar = 3,
  InvalidCondition = 4,
  DuplicateId = 5,
  UnknownCommitment = 6,
  WrongStatus = 7,
  Expired = 8,
  NotExpired = 9,
  TooManyCommitments = 10,
  MixedGroup = 11,
  MixedAsset = 12,
  UnsatisfiedCondition = 13,
  AmountOverflow = 14,
  InvalidGroup = 15,
  GroupExists = 16,
  UnknownGroup = 17,
  NotGroupParticipant = 18,
  RecipientNotAllowed = 19,
  SelfPayment = 20,
  NonCanonicalCoalition = 21,
  EmptyCoalition = 22,
}

export type FundingMeasure = "gross" | "net";

export type Node =
  | { kind: "always" }
  | { kind: "requires"; id: string }
  | { kind: "funding"; recipient: string; asset: string; minAmount: bigint; measure: FundingMeasure }
  | { kind: "all"; children: number[] }
  | { kind: "any"; children: number[] };

/** A condition is a non-empty node list; the last node is the root. */
export type Condition = Node[];

/**
 * Lifecycle. `hypothetical`: terms only, nobody has signed. `authorized`: the owner
 * has approved the terms for registration but nothing is escrowed. `escrowed`: on
 * chain. `settled` / `refunded`: terminal. `expired` is derived from ledger time.
 */
export type Lifecycle = "hypothetical" | "authorized" | "escrowed" | "settled" | "refunded";
export type EffectiveStatus = Lifecycle | "expired";

export interface Group {
  id: string;
  creator: string;
  asset: string;
  participants: string[];
  recipients: string[];
}

export interface Commitment {
  id: string;
  group: string;
  owner: string;
  beneficiary: string;
  asset: string;
  amount: bigint;
  expiresAt: bigint;
  nonce: bigint;
  condition: Condition;
  status: Lifecycle;
}

export type Verdict = { ok: true } | { ok: false; error: ContractError; at?: string };

const OK: Verdict = { ok: true };
const fail = (error: ContractError, at?: string): Verdict => ({ ok: false, error, at });

export function effectiveStatus(c: Commitment, now: bigint): EffectiveStatus {
  if ((c.status === "hypothetical" || c.status === "authorized" || c.status === "escrowed") && c.expiresAt <= now) return "expired";
  return c.status;
}

/** Byte-order comparison of 32-byte lowercase hex IDs (matches BytesN<32> Ord). */
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalize(ids: string[]): string[] {
  return [...ids].sort(compareIds);
}

const isInt = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x);
const isHex32 = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);

/**
 * Mirror of `validate_condition`. Malformed runtime shapes are rejected, never thrown.
 * Without a group, only structure is checked (asset and recipient checks are skipped).
 */
export function validateCondition(selfId: string, group: Group | undefined, nodes: unknown): Verdict {
  if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > LIMITS.maxNodes) return fail(ContractError.InvalidCondition);
  const depth: number[] = [];
  const used: boolean[] = nodes.map(() => false);
  let refs = 0;
  let funding = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i] as any;
    let d: number;
    if (!n || typeof n !== "object") return fail(ContractError.InvalidCondition);
    switch (n.kind) {
      case "always":
        d = 1;
        break;
      case "requires":
        refs++;
        if (!isHex32(n.id) || refs > LIMITS.maxRefs || n.id === selfId) return fail(ContractError.InvalidCondition);
        d = 1;
        break;
      case "funding": {
        funding++;
        const min = n.minAmount;
        if (typeof min !== "bigint" || funding > LIMITS.maxFunding || min <= 0n || min > LIMITS.maxAmount * BigInt(LIMITS.maxCoalition)) {
          return fail(ContractError.InvalidCondition);
        }
        if (n.measure !== "gross" && n.measure !== "net") return fail(ContractError.InvalidCondition);
        if (typeof n.asset !== "string" || typeof n.recipient !== "string") return fail(ContractError.InvalidCondition);
        if (group && n.asset !== group.asset) return fail(ContractError.MixedAsset);
        if (group && !group.recipients.includes(n.recipient)) return fail(ContractError.RecipientNotAllowed);
        d = 1;
        break;
      }
      case "all":
      case "any": {
        const children = n.children;
        if (!Array.isArray(children) || children.length === 0 || children.length > LIMITS.maxChildren) return fail(ContractError.InvalidCondition);
        let maxChild = 0;
        for (const c of children) {
          if (!isInt(c) || c < 0 || c >= i) return fail(ContractError.InvalidCondition);
          used[c] = true;
          maxChild = Math.max(maxChild, depth[c]);
        }
        d = maxChild + 1;
        break;
      }
      default:
        return fail(ContractError.InvalidCondition);
    }
    if (d > LIMITS.maxDepth) return fail(ContractError.InvalidCondition);
    depth[i] = d;
  }
  for (let i = 0; i < nodes.length - 1; i++) if (!used[i]) return fail(ContractError.InvalidCondition);
  return OK;
}

/**
 * Mirror of `register` validation (everything except owner auth and the SAC transfer).
 * `existing` is the set of IDs already registered on chain.
 */
export function validateRegistration(
  group: Group | undefined,
  c: Omit<Commitment, "id" | "status" | "asset">,
  now: bigint,
  existing: ReadonlySet<string> = new Set(),
): Verdict & { id?: string } {
  if (!group || group.id !== c.group) return fail(ContractError.UnknownGroup);
  if (!group.participants.includes(c.owner)) return fail(ContractError.NotGroupParticipant);
  if (!group.recipients.includes(c.beneficiary)) return fail(ContractError.RecipientNotAllowed);
  if (c.owner === c.beneficiary) return fail(ContractError.SelfPayment);
  if (typeof c.amount !== "bigint" || c.amount <= 0n || c.amount > LIMITS.maxAmount) return fail(ContractError.InvalidAmount);
  if (c.expiresAt <= now) return fail(ContractError.InvalidExpiry);
  if (c.expiresAt - now > LIMITS.maxExpirySeconds) return fail(ContractError.ExpiryTooFar);
  const id = commitmentId({ group: c.group, owner: c.owner, beneficiary: c.beneficiary, asset: group.asset, amount: c.amount, expiresAt: c.expiresAt, nonce: c.nonce });
  const v = validateCondition(id, group, c.condition);
  if (!v.ok) return v;
  if (existing.has(id)) return fail(ContractError.DuplicateId);
  return { ok: true, id };
}

function checked(x: bigint): bigint {
  if (x > I128_MAX || x < I128_MIN) throw new OverflowError();
  return x;
}
class OverflowError extends Error {}

/** Mirror of `funding_of`. */
export function fundingOf(members: Commitment[], req: Extract<Node, { kind: "funding" }>): bigint {
  let received = 0n;
  let paid = 0n;
  for (const m of members) {
    if (m.asset !== req.asset) continue;
    if (m.beneficiary === req.recipient && m.owner !== req.recipient) received = checked(received + m.amount);
    if (m.owner === req.recipient && m.beneficiary !== req.recipient) paid = checked(paid + m.amount);
  }
  return req.measure === "gross" ? received : checked(received - paid);
}

/** Mirror of `evaluate`. Returns the value of every node (root last). */
export function evaluateNodes(nodes: Condition, canonicalIds: string[], members: Commitment[]): boolean[] {
  const set = new Set(canonicalIds);
  const value: boolean[] = [];
  for (const n of nodes) {
    switch (n.kind) {
      case "always": value.push(true); break;
      case "requires": value.push(set.has(n.id)); break;
      case "funding": value.push(fundingOf(members, n) >= n.minAmount); break;
      case "all": value.push(n.children.every((c) => value[c])); break;
      case "any": value.push(n.children.some((c) => value[c])); break;
    }
  }
  return value;
}

export type VerifyMode =
  /** Exactly what `settle` accepts now: every member escrowed. */
  | "contract"
  /** Discovery: members may also be hypothetical or authorized, assumed registered with these exact terms. */
  | "proposal";

const ELIGIBLE: Record<VerifyMode, ReadonlySet<Lifecycle>> = {
  contract: new Set(["escrowed"]),
  proposal: new Set(["hypothetical", "authorized", "escrowed"]),
};

/**
 * Mirror of `settle` checks, in the same order. Owner authorisation is not modelled
 * here; `requiredSigners` lists who must authorise the settlement digest.
 */
export function verifyCoalition(
  pool: ReadonlyMap<string, Commitment>,
  ids: string[],
  now: bigint,
  mode: VerifyMode = "contract",
): Verdict & { total?: bigint } {
  if (ids.length === 0) return fail(ContractError.EmptyCoalition);
  if (ids.length > LIMITS.maxCoalition) return fail(ContractError.TooManyCommitments);
  for (let i = 1; i < ids.length; i++) {
    const cmp = compareIds(ids[i - 1], ids[i]);
    if (cmp === 0) return fail(ContractError.DuplicateId, ids[i]);
    if (cmp > 0) return fail(ContractError.NonCanonicalCoalition, ids[i]);
  }
  const members: Commitment[] = [];
  let total = 0n;
  try {
    for (const id of ids) {
      const c = pool.get(id);
      if (!c) return fail(ContractError.UnknownCommitment, id);
      if (!ELIGIBLE[mode].has(c.status)) return fail(ContractError.WrongStatus, id);
      if (c.expiresAt <= now) return fail(ContractError.Expired, id);
      if (members.length) {
        if (members[0].group !== c.group) return fail(ContractError.MixedGroup, id);
        if (members[0].asset !== c.asset) return fail(ContractError.MixedAsset, id);
      }
      total = checked(total + c.amount);
      members.push(c);
    }
    for (const m of members) {
      const v = evaluateNodes(m.condition, ids, members);
      if (!v[v.length - 1]) return fail(ContractError.UnsatisfiedCondition, m.id);
    }
  } catch (e) {
    if (e instanceof OverflowError) return fail(ContractError.AmountOverflow);
    throw e;
  }
  return { ok: true, total };
}

export function requiredSigners(pool: ReadonlyMap<string, Commitment>, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const o = pool.get(id)!.owner;
    if (!out.includes(o)) out.push(o);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Discovery

export interface Transfer { id: string; from: string; to: string; amount: bigint }

export interface CoalitionProposal {
  /** Canonical (ascending) IDs: exactly what `settle` receives. */
  coalition: string[];
  /** Commitments added to the targets. */
  additions: string[];
  /** Additions that are not yet escrowed and must still be authorised and funded. */
  pendingAdditions: string[];
  /** Sum of the added commitments' amounts, paid by their owners (the joiners). */
  additionalAmount: bigint;
  /** Per-owner additional funding: whose cost the additional amount is. */
  additionalByOwner: Record<string, bigint>;
  /** Gross value of target commitments unlocked. Not profit or value created. */
  unlockedExisting: bigint;
  /** Gross value of every transfer in the settlement. */
  totalExecutable: bigint;
  transfers: Transfer[];
  /** Gross receipts per recipient in this settlement. */
  receiptsByRecipient: Record<string, bigint>;
  signers: string[];
}

export type DiscoveryResult =
  | { status: "ok"; complete: true; proposals: CoalitionProposal[]; candidatesConsidered: number; subsetsEvaluated: number; bounds: string }
  | { status: "invalid_targets"; reason: string; verdict?: Verdict }
  | { status: "bound_exceeded"; candidates: number; bounds: string };

export const BOUNDS_DISCLOSURE =
  `Exhaustive over every subset of at most ${LIMITS.maxCandidates} eligible candidate commitments whose coalition fits ` +
  `the contract limit of ${LIMITS.maxCoalition}. Larger coalitions cannot settle, so within the supplied pool the result is complete. ` +
  `It says nothing about commitments outside the pool.`;

/**
 * Find every inclusion-minimal set of additions that makes `targets ∪ additions` a valid
 * coalition. With no targets, finds every inclusion-minimal feasible coalition.
 * Ordering is deterministic (fewest additions, then least additional funding, then IDs)
 * and is not a recommendation: the participants choose by signing.
 */
export function discover(pool: ReadonlyMap<string, Commitment>, targets: string[], now: bigint): DiscoveryResult {
  const targetSet = new Set(targets);
  if (targetSet.size !== targets.length) return { status: "invalid_targets", reason: "Duplicate target." };
  const targetItems: Commitment[] = [];
  for (const id of targets) {
    const c = pool.get(id);
    if (!c) return { status: "invalid_targets", reason: `Unknown target ${id}.` };
    const s = effectiveStatus(c, now);
    if (s !== "escrowed" && s !== "authorized" && s !== "hypothetical") return { status: "invalid_targets", reason: `Target ${id} is ${s}.` };
    if (!validateCondition(c.id, undefined, c.condition).ok) return { status: "invalid_targets", reason: `Target ${id} has a malformed condition.` };
    targetItems.push(c);
  }
  if (targetItems.some((c) => c.group !== targetItems[0].group)) return { status: "invalid_targets", reason: "Targets span groups." };
  if (targets.length > LIMITS.maxCoalition) return { status: "invalid_targets", reason: "Too many targets." };

  const group = targetItems[0]?.group;
  const candidates = [...pool.values()]
    .filter((c) => !targetSet.has(c.id) && ELIGIBLE.proposal.has(c.status) && c.expiresAt > now && (!group || c.group === group))
    .filter((c) => validateCondition(c.id, undefined, c.condition).ok)
    .sort((a, b) => compareIds(a.id, b.id));
  if (candidates.length > LIMITS.maxCandidates) return { status: "bound_exceeded", candidates: candidates.length, bounds: BOUNDS_DISCLOSURE };

  const room = LIMITS.maxCoalition - targets.length;
  const feasibleMasks: number[] = [];
  let evaluated = 0;
  const n = candidates.length;
  for (let mask = 0; mask < 1 << n; mask++) {
    const size = popcount(mask);
    if (size > room || (targets.length === 0 && size === 0)) continue;
    // Skip supersets of an already-feasible set: they cannot be inclusion-minimal.
    // Masks are visited in increasing numeric order, so every subset was seen first.
    if (feasibleMasks.some((f) => (f & mask) === f)) continue;
    const ids = canonicalize([...targets, ...candidates.filter((_, i) => mask & (1 << i)).map((c) => c.id)]);
    evaluated++;
    if (verifyCoalition(pool, ids, now, "proposal").ok) feasibleMasks.push(mask);
  }
  const proposals = feasibleMasks.map((mask) => proposalFor(pool, targets, candidates.filter((_, i) => mask & (1 << i)).map((c) => c.id)));
  proposals.sort((a, b) =>
    a.additions.length - b.additions.length ||
    cmpBig(a.additionalAmount, b.additionalAmount) ||
    compareIds(a.coalition.join(""), b.coalition.join("")));
  return { status: "ok", complete: true, proposals, candidatesConsidered: n, subsetsEvaluated: evaluated, bounds: BOUNDS_DISCLOSURE };
}

function cmpBig(a: bigint, b: bigint): number { return a < b ? -1 : a > b ? 1 : 0; }
function popcount(x: number): number { let c = 0; while (x) { x &= x - 1; c++; } return c; }

export function proposalFor(pool: ReadonlyMap<string, Commitment>, targets: string[], additions: string[]): CoalitionProposal {
  const coalition = canonicalize([...targets, ...additions]);
  const items = coalition.map((id) => pool.get(id)!);
  const add = additions.map((id) => pool.get(id)!);
  const additionalByOwner: Record<string, bigint> = {};
  for (const c of add) additionalByOwner[c.owner] = (additionalByOwner[c.owner] ?? 0n) + c.amount;
  const receiptsByRecipient: Record<string, bigint> = {};
  for (const c of items) receiptsByRecipient[c.beneficiary] = (receiptsByRecipient[c.beneficiary] ?? 0n) + c.amount;
  return {
    coalition,
    additions: canonicalize(additions),
    pendingAdditions: canonicalize(add.filter((c) => c.status !== "escrowed").map((c) => c.id)),
    additionalAmount: add.reduce((s, c) => s + c.amount, 0n),
    additionalByOwner,
    unlockedExisting: targets.reduce((s, id) => s + pool.get(id)!.amount, 0n),
    totalExecutable: items.reduce((s, c) => s + c.amount, 0n),
    transfers: items.map((c) => ({ id: c.id, from: c.owner, to: c.beneficiary, amount: c.amount })),
    receiptsByRecipient,
    signers: requiredSigners(pool, coalition),
  };
}

// ---------------------------------------------------------------------------
// Explanation

export interface Blocker { id: string; unmet: string[] }

/** Why a set of commitments cannot settle on its own: unmet leaves per member. */
export function explainBlocked(pool: ReadonlyMap<string, Commitment>, ids: string[], describe: (id: string) => string = (x) => x.slice(0, 8)): Blocker[] {
  const coalition = canonicalize(ids);
  const members = coalition.map((id) => pool.get(id)!).filter(Boolean);
  const out: Blocker[] = [];
  for (const m of members) {
    const v = evaluateNodes(m.condition, coalition, members);
    if (v[v.length - 1]) continue;
    const unmet = m.condition
      .map((n, i) => ({ n, i }))
      .filter(({ n, i }) => (n.kind === "requires" || n.kind === "funding") && !v[i])
      .map(({ n }) => n.kind === "requires"
        ? `needs ${describe(n.id)} in the same settlement`
        : `needs ${describe((n as any).recipient)} to receive ${(n as any).measure} ≥ ${(n as any).minAmount}`);
    out.push({ id: m.id, unmet });
  }
  return out;
}

/** Human-readable condition, e.g. `D OR (E AND F)`. */
export function describeCondition(nodes: Condition, label: (id: string) => string, recipient: (a: string) => string = (a) => a.slice(0, 6)): string {
  const text: string[] = [];
  nodes.forEach((n, i) => {
    switch (n.kind) {
      case "always": text[i] = "unconditional"; break;
      case "requires": text[i] = label(n.id); break;
      case "funding": text[i] = `${recipient(n.recipient)} ${n.measure} ≥ ${n.minAmount}`; break;
      case "all": text[i] = n.children.map((c) => wrap(nodes[c], text[c])).join(" AND "); break;
      case "any": text[i] = n.children.map((c) => wrap(nodes[c], text[c])).join(" OR "); break;
    }
  });
  return text[nodes.length - 1];
}
/**
 * The complete registered condition, node by node, with full IDs and amounts: what an
 * owner's signature on the settlement digest commits to. The last node is the root.
 */
export function conditionTerms(nodes: Condition, label: (id: string) => string | undefined = () => undefined): string[] {
  return nodes.map((n, i) => {
    const root = i === nodes.length - 1 ? " (root)" : "";
    switch (n.kind) {
      case "always": return `#${i} always${root}`;
      case "requires": { const l = label(n.id); return `#${i} requires commitment ${n.id}${l ? ` (${l})` : ""}${root}`; }
      case "funding": return `#${i} ${n.recipient} receives at least ${n.minAmount} of ${n.asset}, ${n.measure}${root}`;
      case "all": return `#${i} all of ${n.children.map((c) => `#${c}`).join(", ")}${root}`;
      case "any": return `#${i} any of ${n.children.map((c) => `#${c}`).join(", ")}${root}`;
    }
  });
}

function wrap(n: Node, s: string) { return n.kind === "all" || n.kind === "any" ? `(${s})` : s; }

export function poolOf(items: Commitment[]): Map<string, Commitment> {
  return new Map(items.map((c) => [c.id, c]));
}
