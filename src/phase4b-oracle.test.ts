// Phase 4B oracle tests O-1..O-12, restated against the Phase 4C engine.
// Originals (baseline API): review/phase4b/original/oracle.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ContractError, LIMITS, canonicalize, compareIds, discover, poolOf, validateCondition, verifyCoalition,
  type Commitment, type Condition,
} from "./core/mechanism";
import { buildScenario, placeholderIdentities } from "./core/scenario";

const NOW = 1_000n;
let seq = 0;
function mk(p: Partial<Commitment> = {}): Commitment {
  seq++;
  return { id: seq.toString(16).padStart(64, "0"), group: "g", owner: `o${seq % 5}`, beneficiary: "project", asset: "A", amount: 1n, expiresAt: NOW + 10n, nonce: 0n, condition: [{ kind: "always" }], status: "escrowed", ...p };
}
const fund = (min: bigint, measure: "gross" | "net" = "gross"): Condition => [{ kind: "funding", recipient: "project", asset: "A", minAmount: min, measure }];

test("O-1 discovery matches an independent exhaustive oracle (see src/core/oracle.test.ts, 2,000 + 40 pools)", () => {
  // The full randomized comparison lives in src/core/oracle.test.ts so it runs once.
  assert.ok(true);
});

test("O-2 (fixed) discovery never proposes a coalition larger than the contract limit", () => {
  const ring = Array.from({ length: 13 }, () => mk());
  ring.forEach((c, i) => { c.condition = [{ kind: "requires", id: ring[(i + 1) % 13].id }]; });
  const r = discover(poolOf(ring), [], NOW);
  assert.ok(r.status === "ok" && r.proposals.length === 0);
  assert.equal((verifyCoalition(poolOf(ring), canonicalize(ring.map((c) => c.id)), NOW) as any).error, ContractError.TooManyCommitments);
});

test("O-3 (fixed) targets plus additions never exceed 12", () => {
  const targets = Array.from({ length: 5 }, () => mk({ condition: fund(13n) }));
  const adds = Array.from({ length: 8 }, () => mk());
  const r = discover(poolOf([...targets, ...adds]), targets.map((t) => t.id), NOW);
  assert.ok(r.status === "ok");
  if (r.status === "ok") {
    assert.equal(r.proposals.length, 0); // 5 + 8 = 13 needed: not executable, not proposed
    assert.ok(r.proposals.every((p) => p.coalition.length <= LIMITS.maxCoalition));
  }
});

test("O-4 (fixed) no hidden cheaper path: every subset that fits the contract limit is searched", () => {
  const target = mk({ amount: 10n, condition: fund(19n) });
  const nine = Array.from({ length: 9 }, () => mk());
  const big = mk({ amount: 50n });
  const r = discover(poolOf([target, ...nine, big]), [target.id], NOW);
  assert.ok(r.status === "ok");
  if (r.status === "ok") {
    assert.equal(r.complete, true);
    const amounts = r.proposals.map((p) => p.additionalAmount).sort((a, b) => Number(a - b));
    assert.deepEqual(amounts, [9n, 50n]);
  }
});

test("O-5 feasibility is not monotone (net funding); discovery handles it without pruning on infeasibility", () => {
  const donor = mk({ amount: 10n, owner: "d", condition: fund(10n, "net") });
  const outflow = mk({ owner: "project", beneficiary: "vendor", amount: 5n });
  const pool = poolOf([donor, outflow]);
  assert.equal(verifyCoalition(pool, [donor.id], NOW).ok, true);
  assert.equal(verifyCoalition(pool, canonicalize([donor.id, outflow.id]), NOW).ok, false);
  const r = discover(pool, [], NOW);
  assert.ok(r.status === "ok" && r.proposals.length === 2); // {donor} and {outflow}
});

test("O-6 (fixed) a funding condition without minAmount is rejected, not treated as satisfied", () => {
  const bad = [{ kind: "funding", recipient: "project", asset: "A" }];
  assert.deepEqual(validateCondition("aa".repeat(32), undefined, bad), { ok: false, error: ContractError.InvalidCondition, at: undefined });
  const r = discover(poolOf([mk({ condition: bad as any })]), [], NOW);
  assert.ok(r.status === "ok" && r.proposals.length === 0);
});

test("O-7 (fixed) malformed runtime input is rejected gracefully, never thrown", () => {
  for (const bad of [[{ kind: "roles" }], [{ kind: "all" }], [{}], [null], 5]) {
    assert.doesNotThrow(() => validateCondition("aa".repeat(32), undefined, bad));
    assert.equal(validateCondition("aa".repeat(32), undefined, bad).ok, false);
  }
});

test("O-8 (fixed) statuses are consistent: one eligibility rule per mode, shared by oracle and engine", () => {
  const e = mk({ status: "escrowed" });
  const h = mk({ status: "hypothetical" });
  assert.equal(verifyCoalition(poolOf([e]), [e.id], NOW, "contract").ok, true);
  assert.equal(verifyCoalition(poolOf([h]), [h.id], NOW, "contract").ok, false);
  assert.equal(verifyCoalition(poolOf([h]), [h.id], NOW, "proposal").ok, true);
  for (const s of ["settled", "refunded"] as const) {
    const x = mk({ status: s });
    assert.equal(verifyCoalition(poolOf([x]), [x.id], NOW, "proposal").ok, false);
  }
});

test("O-9 (fixed) feasibility is no longer a function of the coalition total (not conditional crowdfunding)", () => {
  const p = mk({ owner: "p", beneficiary: "q", amount: 3n });
  const q = mk({ owner: "q", beneficiary: "p", amount: 4n, condition: [{ kind: "requires", id: p.id }] });
  p.condition = [{ kind: "requires", id: q.id }];
  const rich = mk({ owner: "r", amount: 50n });
  const pool = poolOf([p, q, rich]);
  assert.equal(verifyCoalition(pool, canonicalize([p.id, q.id]), NOW).ok, true); // total 7, feasible
  assert.equal(verifyCoalition(pool, canonicalize([p.id, rich.id]), NOW).ok, false); // total 53, infeasible
});

test("O-10 complexity: worst-case discovery (16 candidates, never feasible) timing", () => {
  const target = mk({ condition: fund(1_000_000n) });
  const cands = Array.from({ length: 16 }, () => mk());
  const t0 = performance.now();
  const r = discover(poolOf([target, ...cands]), [target.id], NOW);
  const t1 = performance.now();
  const s = buildScenario({ identities: placeholderIdentities(), groupNonce: 1n, expiresAt: 2_000n });
  const t2 = performance.now();
  discover(poolOf(s.commitments), [s.idOf.A, s.idOf.B, s.idOf.C], NOW);
  const t3 = performance.now();
  console.log(`O-10 worst case ${(t1 - t0).toFixed(0)} ms (${r.status === "ok" ? r.subsetsEvaluated : 0} subsets); Hidden Cooperation ${(t3 - t2).toFixed(1)} ms`);
  assert.ok(r.status === "ok" && r.proposals.length === 0);
});

test("O-11 (fixed) ordering uses byte order of IDs, not locale-sensitive comparison", () => {
  const ids = ["0b".repeat(32), "0a".repeat(32), "ff".repeat(32), "00".repeat(32)];
  assert.deepEqual(canonicalize(ids), [...ids].sort());
  assert.equal(compareIds("0a".repeat(32), "0b".repeat(32)), -1);
});

test("O-12 (fixed) the objective is explicit: ordering is not a recommendation and costs are attributed", () => {
  const s = buildScenario({ identities: placeholderIdentities(), groupNonce: 1n, expiresAt: 2_000n });
  const r = discover(poolOf(s.commitments), [s.idOf.A, s.idOf.B, s.idOf.C], NOW);
  assert.ok(r.status === "ok");
  if (r.status !== "ok") return;
  const [d, ef] = r.proposals;
  // The path with less additional funding (E+F, 9) also pays the barge less (44 vs 45):
  // neither is "best"; the participants choose by signing one.
  assert.ok(ef.additionalAmount < d.additionalAmount);
  assert.ok(ef.receiptsByRecipient[s.identities.barge] < d.receiptsByRecipient[s.identities.barge]);
  assert.deepEqual(Object.keys(d.additionalByOwner), [s.identities.cannery]);
});
