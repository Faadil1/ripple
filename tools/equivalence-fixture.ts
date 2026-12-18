// Generates fixtures/equivalence.json: randomized registration and settlement cases with
// the TypeScript mirror's verdicts. contract/src/equivalence.rs replays every case
// against the real contract and asserts identical error codes, IDs and totals.
//
//   node --import tsx tools/equivalence-fixture.ts          # writes the fixture
//   (src/core/equivalence.test.ts checks the committed fixture is current)

import { StrKey, hash } from "@stellar/stellar-sdk";
import { writeFileSync } from "node:fs";
import { groupId, settlementDigest } from "../src/core/ids";
import {
  ContractError, LIMITS, canonicalize, discover, validateRegistration, verifyCoalition,
  type Commitment, type Condition, type Group, type Node,
} from "../src/core/mechanism";

/** Deterministic SAC address produced by `Env::default()` in the Rust harness (asserted there). */
export const HARNESS_ASSET = "CBEPDNVYXQGWB5YUBXKJWYJA7OXTZW5LFLNO5JRRGE6Z6C5OSUZPCCEL";
/** Address the Soroban test environment assigns to the escrow contract (asserted in equivalence.rs). */
export const HARNESS_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHK3M";
const OTHER_ASSET = StrKey.encodeContract(hash(new TextEncoder().encode("ripple/equivalence/other-asset") as any) as any);
export const REGISTER_AT = 1_000n;
export const SETTLE_AT = 2_000n;

type JNode =
  | { k: "always" }
  | { k: "requires"; ref?: number; raw?: string }
  | { k: "funding"; recipient: string; asset: string; min: string; measure: "gross" | "net" }
  | { k: "all" | "any"; children: number[] };

export interface FixtureCommitment {
  group: number; owner: string; beneficiary: string; amount: string; expiresAt: string; nonce: string;
  condition: JNode[]; post: "escrowed" | "settled" | "refunded";
  expect: { error: number; id?: string };
}
export interface FixtureCase {
  seed: number;
  groups: { creator: string; nonce: string; participants: string[]; recipients: string[]; id: string }[];
  commitments: FixtureCommitment[];
  coalitions: { ids: string[]; expect: { error: number; total?: string; digest?: string } }[];
}
export interface Fixture { asset: string; contract: string; registerAt: string; settleAt: string; generator: string; cases: FixtureCase[] }

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 2 ** 32);
}

function party(i: number): string {
  return StrKey.encodeContract(hash(new TextEncoder().encode(`ripple/equivalence/party/${i}`) as any) as any);
}

function toNode(j: JNode, ids: (string | undefined)[]): Node {
  switch (j.k) {
    case "always": return { kind: "always" };
    case "requires": return { kind: "requires", id: j.raw ?? ids[j.ref!] ?? "00".repeat(32) };
    case "funding": return { kind: "funding", recipient: j.recipient, asset: j.asset, minAmount: BigInt(j.min), measure: j.measure };
    default: return { kind: j.k, children: j.children };
  }
}

export function generateCase(seed: number): FixtureCase {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const parties = Array.from({ length: 7 }, (_, i) => party(i));
  const groupCount = r() < 0.25 ? 2 : 1;
  const groups = Array.from({ length: groupCount }, (_, gi) => {
    const participants = parties.filter((_, i) => i < 6 && r() < 0.85);
    if (!participants.length) participants.push(parties[0]);
    const recipients = parties.filter(() => r() < 0.6);
    if (!recipients.length) recipients.push(parties[6]);
    const creator = parties[6];
    const nonce = BigInt(seed * 10 + gi);
    return { creator, nonce: String(nonce), participants, recipients, id: groupId(creator, nonce) };
  });
  const policy = (gi: number): Group => ({ id: groups[gi].id, creator: groups[gi].creator, asset: HARNESS_ASSET, participants: groups[gi].participants, recipients: groups[gi].recipients });

  const n = 2 + Math.floor(r() * 8);
  const specs: Omit<FixtureCommitment, "expect" | "post">[] = [];
  for (let i = 0; i < n; i++) {
    const gi = Math.floor(r() * groupCount);
    const owner = r() < 0.92 ? pick(groups[gi].participants) : pick(parties);
    let beneficiary = r() < 0.9 ? pick(groups[gi].recipients) : pick(parties);
    if (beneficiary === owner && r() < 0.7) beneficiary = pick(groups[gi].recipients);
    const amountRoll = r();
    const amount = amountRoll < 0.02 ? 0n : amountRoll < 0.03 ? LIMITS.maxAmount + 1n : amountRoll < 0.04 ? LIMITS.maxAmount : BigInt(1 + Math.floor(r() * 20));
    const expRoll = r();
    const expiresAt = expRoll < 0.03 ? REGISTER_AT : expRoll < 0.05 ? REGISTER_AT + LIMITS.maxExpirySeconds + 1n : expRoll < 0.2 ? 1_500n : 50_000n;
    const nonce = BigInt(Math.floor(r() * 3));
    specs.push({ group: gi, owner, beneficiary, amount: String(amount), expiresAt: String(expiresAt), nonce: String(nonce), condition: [] });
  }
  if (r() < 0.3 && specs.length > 1) specs.push({ ...specs[0] }); // exact duplicate terms

  const genCondition = (self: number): JNode[] => {
    const nodes: JNode[] = [];
    const leaf = (): number => {
      const roll = r();
      if (roll < 0.15) nodes.push({ k: "always" });
      else if (roll < 0.7) {
        const ref = Math.floor(r() * specs.length);
        nodes.push(r() < 0.05 ? { k: "requires", raw: "ab".repeat(32) } : { k: "requires", ref: ref === self && r() < 0.8 ? (ref + 1) % specs.length : ref });
      } else {
        const g = groups[specs[self].group];
        nodes.push({ k: "funding", recipient: r() < 0.9 ? pick(g.recipients) : pick(parties), asset: r() < 0.95 ? HARNESS_ASSET : OTHER_ASSET, min: String(r() < 0.03 ? 0 : 1 + Math.floor(r() * 40)), measure: r() < 0.5 ? "gross" : "net" });
      }
      return nodes.length - 1;
    };
    const tree = (depth: number): number => {
      if (depth >= 1 + Math.floor(r() * 5) || r() < 0.35) return leaf();
      const k = 1 + Math.floor(r() * (r() < 0.05 ? 10 : 3));
      const children = Array.from({ length: k }, () => tree(depth + 1));
      nodes.push({ k: r() < 0.5 ? "all" : "any", children });
      return nodes.length - 1;
    };
    tree(1);
    const roll = r();
    if (roll < 0.02) return [];
    if (roll < 0.04) nodes.unshift({ k: "always" }); // unreachable node, shifts indices
    if (roll >= 0.02 && roll < 0.04) return nodes.map((x) => (x.k === "all" || x.k === "any") ? { ...x, children: x.children.map((c) => c + 1) } : x);
    return nodes;
  };
  for (let i = 0; i < specs.length; i++) specs[i].condition = genCondition(i);

  // Predicted IDs (needed to resolve refs, including refs to later commitments).
  const predicted = specs.map((s) => {
    const v = validateRegistration(policy(s.group), { ...s, group: groups[s.group].id, amount: BigInt(s.amount), expiresAt: BigInt(s.expiresAt), nonce: BigInt(s.nonce), condition: [{ kind: "always" }] }, REGISTER_AT);
    return v.ok ? v.id : undefined;
  });

  const registry = new Map<string, Commitment>();
  const commitments: FixtureCommitment[] = [];
  for (const s of specs) {
    const condition: Condition = s.condition.map((j) => toNode(j, predicted));
    const v = validateRegistration(policy(s.group), { group: groups[s.group].id, owner: s.owner, beneficiary: s.beneficiary, amount: BigInt(s.amount), expiresAt: BigInt(s.expiresAt), nonce: BigInt(s.nonce), condition }, REGISTER_AT, new Set(registry.keys()));
    let post: FixtureCommitment["post"] = "escrowed";
    if (v.ok) {
      const roll = r();
      post = roll < 0.08 ? "settled" : roll < 0.16 ? "refunded" : "escrowed";
      registry.set(v.id!, { id: v.id!, group: groups[s.group].id, owner: s.owner, beneficiary: s.beneficiary, asset: HARNESS_ASSET, amount: BigInt(s.amount), expiresAt: BigInt(s.expiresAt), nonce: BigInt(s.nonce), condition, status: post });
    }
    const resolved: JNode[] = s.condition.map((j, i) => j.k === "requires" ? { k: "requires", raw: (condition[i] as { id: string }).id } : j);
    commitments.push({ ...s, condition: resolved, post, expect: v.ok ? { error: 0, id: v.id } : { error: v.error } });
  }

  // Coalitions: discovered proposals, random subsets, and malformed submissions.
  const ids = [...registry.keys()];
  const proposals: string[][] = [];
  const d = discover(new Map([...registry].filter(([, c]) => c.status === "escrowed")), [], SETTLE_AT);
  if (d.status === "ok") proposals.push(...d.proposals.slice(0, 4).map((p) => p.coalition));
  for (let k = 0; k < 5; k++) proposals.push(canonicalize(ids.filter(() => r() < 0.5)));
  if (ids.length >= 2) {
    const sorted = canonicalize(ids);
    proposals.push([...sorted].reverse());
    proposals.push([sorted[0], sorted[0]]);
  }
  proposals.push(canonicalize([...ids.slice(0, 2), "ff".repeat(32)]));
  if (r() < 0.1) proposals.push(Array.from({ length: 13 }, (_, i) => i.toString(16).padStart(64, "0")));

  const coalitions: FixtureCase["coalitions"] = [];
  for (const p of proposals) {
    const v = verifyCoalition(registry, p, SETTLE_AT, "contract");
    if (v.ok) for (const id of p) registry.get(id)!.status = "settled";
    const digest = v.ok ? settlementDigest(HARNESS_CONTRACT, registry.get(p[0])!.group, p.map((id) => ({ id, condition: registry.get(id)!.condition }))) : undefined;
    coalitions.push({ ids: p, expect: v.ok ? { error: 0, total: String(v.total), digest } : { error: v.error } });
  }
  return { seed, groups: groups.map((g) => ({ ...g })), commitments, coalitions };
}

export function generateFixture(count = 400): Fixture {
  return {
    asset: HARNESS_ASSET, contract: HARNESS_CONTRACT, registerAt: String(REGISTER_AT), settleAt: String(SETTLE_AT),
    generator: "tools/equivalence-fixture.ts",
    cases: Array.from({ length: count }, (_, i) => generateCase(i + 1)),
  };
}

export function summarize(f: Fixture) {
  const reg: Record<string, number> = {};
  const set: Record<string, number> = {};
  for (const c of f.cases) {
    for (const x of c.commitments) reg[ContractError[x.expect.error] ?? "Ok"] = (reg[ContractError[x.expect.error] ?? "Ok"] ?? 0) + 1;
    for (const x of c.coalitions) set[ContractError[x.expect.error] ?? "Ok"] = (set[ContractError[x.expect.error] ?? "Ok"] ?? 0) + 1;
  }
  return { cases: f.cases.length, registrations: reg, settlements: set };
}

if (process.argv[1]?.endsWith("equivalence-fixture.ts")) {
  const f = generateFixture();
  writeFileSync(new URL("../fixtures/equivalence.json", import.meta.url), JSON.stringify(f) + "\n");
  console.log(JSON.stringify(summarize(f), null, 1));
}
