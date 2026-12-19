// Hidden Cooperation / 001: a ring of conditional payments across three beneficiaries.
// All parties are synthetic. Nothing here hard-codes the expected unlock paths:
// discovery computes them from the commitments' terms and conditions.

import { StrKey, hash } from "@stellar/stellar-sdk";
import { groupId, commitmentId } from "./ids";
import type { Commitment, Condition, Group, Lifecycle } from "./mechanism";

export const NATIVE_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
/** One displayed unit = 100,000 stroops = 0.01 XLM on testnet. */
export const STROOPS_PER_UNIT = 100_000n;

export const ROLES = ["coordinator", "residents", "carpenter", "barge", "mill", "cannery", "market", "oyster"] as const;
export type Role = typeof ROLES[number];

export const PARTY_LABELS: Record<Role, string> = {
  coordinator: "Harbor coordinator (synthetic)",
  residents: "Residents' dock fund (synthetic)",
  carpenter: "Dock carpenter (synthetic)",
  barge: "Timber barge operator (synthetic)",
  mill: "Lumber mill (synthetic)",
  cannery: "Fish cannery (synthetic)",
  market: "Fish market (synthetic)",
  oyster: "Oyster farm (synthetic)",
};

/**
 * Placeholder public keys for the local simulation: the hash of a label used as an
 * ed25519 public key. No secret key is known for them, so they can never sign.
 */
export function placeholderIdentities(): Record<Role, string> {
  const enc = new TextEncoder();
  return Object.fromEntries(ROLES.map((r) => [r, StrKey.encodeEd25519PublicKey(hash(enc.encode(`ripple/simulation/hidden-001/${r}`) as any) as any)])) as Record<Role, string>;
}

export type Letter = "A" | "B" | "C" | "D" | "E" | "F";

export interface Spec {
  letter: Letter;
  owner: Role;
  beneficiary: Role;
  units: bigint;
  /** Economic rationale shown to the visitor. */
  why: string;
  /** Condition expressed over letters, compiled to node lists once IDs are known. */
  requires: ConditionSpec;
  status: Lifecycle;
}

export type ConditionSpec =
  | { kind: "always" }
  | { kind: "ref"; letter: Letter }
  | { kind: "all" | "any"; of: ConditionSpec[] };

export const C_VARIANTS: Record<string, { label: string; spec: ConditionSpec }> = {
  original: { label: "D OR (E AND F)", spec: { kind: "any", of: [{ kind: "ref", letter: "D" }, { kind: "all", of: [{ kind: "ref", letter: "E" }, { kind: "ref", letter: "F" }] }] } },
  d_only: { label: "D only", spec: { kind: "ref", letter: "D" } },
  ef_only: { label: "E AND F only", spec: { kind: "all", of: [{ kind: "ref", letter: "E" }, { kind: "ref", letter: "F" }] } },
  any_one: { label: "D OR E OR F", spec: { kind: "any", of: [{ kind: "ref", letter: "D" }, { kind: "ref", letter: "E" }, { kind: "ref", letter: "F" }] } },
  all_three: { label: "D AND E AND F", spec: { kind: "all", of: [{ kind: "ref", letter: "D" }, { kind: "ref", letter: "E" }, { kind: "ref", letter: "F" }] } },
};

export function hiddenCooperationSpecs(): Spec[] {
  return [
    { letter: "A", owner: "residents", beneficiary: "carpenter", units: 40n, status: "escrowed", requires: { kind: "ref", letter: "B" },
      why: "The residents pay the carpenter to rebuild the dock, but only if the carpenter's timber delivery is booked (B)." },
    { letter: "B", owner: "carpenter", beneficiary: "barge", units: 35n, status: "escrowed", requires: { kind: "ref", letter: "C" },
      why: "The carpenter books the barge to deliver timber, but only if the barge has reserved the timber at the mill (C)." },
    { letter: "C", owner: "barge", beneficiary: "mill", units: 25n, status: "escrowed", requires: C_VARIANTS.original.spec,
      why: "The barge reserves timber at the mill, but only if its return trip is paid: the cannery's full load (D), or the market's and the oyster farm's half loads together (E and F)." },
    { letter: "D", owner: "cannery", beneficiary: "barge", units: 10n, status: "hypothetical", requires: { kind: "ref", letter: "A" },
      why: "The cannery pays the barge to carry its catch on the return leg, but only if the dock is rebuilt so it can load there (A)." },
    { letter: "E", owner: "market", beneficiary: "barge", units: 4n, status: "hypothetical", requires: { kind: "ref", letter: "A" },
      why: "The fish market pays for half a return load, but only if the dock is rebuilt (A)." },
    { letter: "F", owner: "oyster", beneficiary: "barge", units: 5n, status: "hypothetical", requires: { kind: "ref", letter: "A" },
      why: "The oyster farm pays for the other half load, but only if the dock is rebuilt (A)." },
  ];
}

export interface BuiltScenario {
  group: Group;
  commitments: Commitment[];
  letterOf: Map<string, Letter>;
  idOf: Record<Letter, string>;
  specs: Spec[];
  identities: Record<Role, string>;
  roleOf: Map<string, Role>;
}

export interface BuildOptions {
  identities: Record<Role, string>;
  asset?: string;
  groupNonce: bigint;
  expiresAt: bigint;
  /** Units are multiplied by this to get on-chain base units. */
  unitScale?: bigint;
  specs?: Spec[];
  /** Letters excluded from the pool (withdrawn / removed by the visitor). */
  removed?: ReadonlySet<Letter>;
  /**
   * Amended amounts. Conditions are compiled against the ORIGINAL terms' IDs, so an
   * amended commitment gets a new ID and no longer satisfies references to the original.
   */
  amendedUnits?: Partial<Record<Letter, bigint>>;
}

export function compileCondition(spec: ConditionSpec, idOf: (l: Letter) => string): Condition {
  const nodes: Condition = [];
  const emit = (s: ConditionSpec): number => {
    if (s.kind === "always") nodes.push({ kind: "always" });
    else if (s.kind === "ref") nodes.push({ kind: "requires", id: idOf(s.letter) });
    else {
      const children = s.of.map(emit);
      nodes.push({ kind: s.kind, children });
    }
    return nodes.length - 1;
  };
  emit(spec);
  return nodes;
}

export function buildScenario(o: BuildOptions): BuiltScenario {
  const asset = o.asset ?? NATIVE_SAC_TESTNET;
  const scale = o.unitScale ?? 1n;
  const specs = o.specs ?? hiddenCooperationSpecs();
  const ids = o.identities;
  const owners = [...new Set(specs.map((s) => ids[s.owner]))];
  const recipients = [...new Set(specs.map((s) => ids[s.beneficiary]))];
  const group: Group = { id: groupId(ids.coordinator, o.groupNonce), creator: ids.coordinator, asset, participants: owners, recipients };
  const idOf = {} as Record<Letter, string>;
  // Nonces are per letter so that each commitment's ID is distinct and stable.
  specs.forEach((s, i) => {
    idOf[s.letter] = commitmentId({ group: group.id, owner: ids[s.owner], beneficiary: ids[s.beneficiary], asset, amount: s.units * scale, expiresAt: o.expiresAt, nonce: BigInt(i + 1) });
  });
  const actualId = { ...idOf };
  const commitments: Commitment[] = specs
    .filter((s) => !o.removed?.has(s.letter))
    .map((s) => {
      const units = o.amendedUnits?.[s.letter] ?? s.units;
      const nonce = BigInt(specs.indexOf(s) + 1);
      const id = units === s.units ? idOf[s.letter]
        : commitmentId({ group: group.id, owner: ids[s.owner], beneficiary: ids[s.beneficiary], asset, amount: units * scale, expiresAt: o.expiresAt, nonce });
      actualId[s.letter] = id;
      return {
        id, group: group.id, owner: ids[s.owner], beneficiary: ids[s.beneficiary], asset,
        amount: units * scale, expiresAt: o.expiresAt, nonce,
        condition: compileCondition(s.requires, (l) => idOf[l]), status: s.status,
      };
    });
  return {
    group, commitments, specs, identities: ids, idOf: actualId,
    letterOf: new Map([...specs.map((s) => [idOf[s.letter], s.letter] as const), ...specs.map((s) => [actualId[s.letter], s.letter] as const)]),
    roleOf: new Map(ROLES.map((r) => [ids[r], r])),
  };
}
