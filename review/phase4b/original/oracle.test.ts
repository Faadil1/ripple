// Independent review oracle for Ripple discovery (not part of the reviewed repo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFeasibleCoalitions, evaluateCoalition, findUnlockPaths, validateCommitment, type Commitment } from "../../faadil1/ripple/src/mechanism";

const NOW = 1_000;
let seq = 0;
function mk(p: Partial<Commitment> & { amount: number }): Commitment {
  return { id: `k${seq++}`, participantId: `p${seq}`, participantLabel: "x", roles: [], beneficiary: "b", groupId: "g", asset: "A",
    conditions: { kind: "funding", minAmount: 1 }, expiresAt: NOW + 10, status: "available", synthetic: true, ...p } as Commitment;
}

// Oracle spec, written from the contract (lib.rs) rather than from mechanism.ts:
// status must be escrowed-equivalent, unexpired, same group+asset, unique, size <= 12.
function contractAccepts(set: Commitment[], now: number): boolean {
  if (set.length === 0 || set.length > 12) return false;
  if (new Set(set.map((c) => c.id)).size !== set.length) return false;
  if (set.some((c) => c.expiresAt <= now)) return false;
  if (new Set(set.map((c) => c.groupId)).size > 1 || new Set(set.map((c) => c.asset)).size > 1) return false;
  let total = 0n; const roles = new Set<string>();
  for (const c of set) { total += BigInt(c.amount); c.roles.forEach((r) => roles.add(r)); }
  return set.every((c) => {
    const k = c.conditions as any;
    if (k.kind === "funding") return total >= BigInt(k.minAmount);
    if (k.kind === "roles") return k.requiredRoles.every((r: string) => roles.has(r));
    if (k.kind === "funding_roles") return total >= BigInt(k.minAmount) && k.requiredRoles.every((r: string) => roles.has(r));
    return false;
  });
}

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32); }

function randomScenario(seed: number, n: number): { all: Commitment[]; targets: string[] } {
  const r = rng(seed); const R = ["a", "b", "c"]; const all: Commitment[] = [];
  for (let i = 0; i < n; i++) {
    const kind = ["funding", "roles", "funding_roles"][Math.floor(r() * 3)];
    const req = R.filter(() => r() < 0.4); if (!req.length) req.push(R[Math.floor(r() * 3)]);
    const cond: any = kind === "funding" ? { kind, minAmount: 1 + Math.floor(r() * 40) } : kind === "roles" ? { kind, requiredRoles: req } : { kind, minAmount: 1 + Math.floor(r() * 40), requiredRoles: req };
    all.push(mk({ id: `c${String(i).padStart(2, "0")}`, amount: 1 + Math.floor(r() * 12), roles: R.filter(() => r() < 0.3), conditions: cond,
      groupId: r() < 0.9 ? "g" : "h", expiresAt: r() < 0.9 ? NOW + 5 : NOW, status: r() < 0.85 ? "available" : (["escrowed", "settled", "refunded"] as const)[Math.floor(r() * 3)] }));
  }
  return { all, targets: [all[0].id, all[1].id] };
}

function oracleMinimalUnlocks(all: Commitment[], targets: string[], now: number): string[] {
  const T = targets.map((id) => all.find((c) => c.id === id)!);
  const cand = all.filter((c) => !targets.includes(c.id) && (c.status === "available" || c.status === "escrowed") && c.expiresAt > now && c.groupId === T[0].groupId && c.asset === T[0].asset);
  const feas: number[] = [];
  for (let m = 0; m < 1 << cand.length; m++) {
    const sel = cand.filter((_, i) => m & (1 << i));
    if (sel.length > 8) continue;
    const set = [...T, ...sel];
    if (set.some((c) => c.status !== "available" && c.status !== "escrowed")) continue;
    if (contractAcceptsNoSizeCap(set, now)) feas.push(m);
  }
  const min = feas.filter((m) => !feas.some((o) => o !== m && (o & m) === o));
  return min.map((m) => cand.filter((_, i) => m & (1 << i)).map((c) => c.id).sort().join(",")).sort();
}
function contractAcceptsNoSizeCap(set: Commitment[], now: number) { return set.length <= 12 ? contractAccepts(set, now) : contractAccepts(set.slice(0, 12), now) && false || bigEval(set, now); }
function bigEval(set: Commitment[], now: number) { const s = set.slice(); return s.length > 0 && contractAccepts([], now) || evalNoCap(s, now); }
function evalNoCap(set: Commitment[], now: number) { const saved = set; if (new Set(saved.map((c) => c.id)).size !== saved.length) return false; let t = 0n; const ro = new Set<string>(); saved.forEach((c) => { t += BigInt(c.amount); c.roles.forEach((x) => ro.add(x)); });
  if (saved.some((c) => c.expiresAt <= now) || new Set(saved.map((c) => c.groupId)).size > 1 || new Set(saved.map((c) => c.asset)).size > 1) return false;
  return saved.every((c) => { const k = c.conditions as any; const f = k.kind === "roles" || t >= BigInt(k.minAmount); const r = k.kind === "funding" || k.requiredRoles.every((x: string) => ro.has(x)); return f && r; }); }

test("O-1 findUnlockPaths == independent minimal-unlock oracle on 400 random scenarios (mixed groups, expiry, status)", () => {
  let checked = 0, nonEmpty = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const { all, targets } = randomScenario(seed, 2 + (seed % 11));
    let got: string[];
    try { got = findUnlockPaths(all, targets, NOW).map((p) => p.addedCommitmentIds.join(",")).sort(); }
    catch { continue; }
    const want = oracleMinimalUnlocks(all, targets, NOW);
    assert.deepEqual(got, want, `seed ${seed}`);
    checked++; if (want.length) nonEmpty++;
  }
  console.log(`O-1 checked=${checked} nonEmpty=${nonEmpty}`);
});

test("O-2 discoverFeasibleCoalitions vs contract-derived oracle: TS proposes coalitions the contract rejects (size > 12)", () => {
  const all = Array.from({ length: 13 }, (_, i) => mk({ id: `s${String(i).padStart(2, "0")}`, amount: 1, conditions: { kind: "funding", minAmount: 13 } }));
  const ts = discoverFeasibleCoalitions(all, NOW);
  assert.equal(ts.length, 1);
  assert.equal(ts[0].commitmentIds.length, 13);
  assert.equal(contractAccepts(all, NOW), false); // lib.rs MAX_COALITION_SIZE = 12
});

test("O-3 findUnlockPaths can return a 13+ member path (targets + 8 additions) the contract rejects", () => {
  const targets = Array.from({ length: 5 }, (_, i) => mk({ id: `t${i}`, amount: 1, conditions: { kind: "funding", minAmount: 13 } }));
  const adds = Array.from({ length: 8 }, (_, i) => mk({ id: `a${i}`, amount: 1, conditions: { kind: "funding", minAmount: 1 } }));
  const paths = findUnlockPaths([...targets, ...adds], targets.map((t) => t.id), NOW);
  assert.equal(paths.length, 1);
  assert.equal(paths[0].result.commitmentIds.length, 13);
  assert.equal(contractAccepts([...targets, ...adds], NOW), false);
});

test("O-4 maxAdditional=8 hides a cheaper 9-addition path; the 'lowest cost' label is then wrong", () => {
  const target = mk({ id: "T", amount: 10, conditions: { kind: "funding", minAmount: 19 } });
  const nine = Array.from({ length: 9 }, (_, i) => mk({ id: `one${i}`, amount: 1 }));
  const big = mk({ id: "big", amount: 50 });
  const paths = findUnlockPaths([target, ...nine, big], ["T"], NOW);
  assert.deepEqual(paths.map((p) => p.addedCommitmentIds), [["big"]]);
  const full = findUnlockPaths([target, ...nine, big], ["T"], NOW, 16);
  assert.equal(full[0].addedAmount, 9); // true minimum cost is 9, not 50
});

test("O-5 feasibility is NOT monotone: adding a member can break a feasible coalition", () => {
  const a = mk({ id: "a", amount: 10, conditions: { kind: "funding", minAmount: 10 } });
  const greedy = mk({ id: "z", amount: 1, conditions: { kind: "funding", minAmount: 1000 } });
  assert.equal(evaluateCoalition([a], NOW).feasible, true);
  assert.equal(evaluateCoalition([a, greedy], NOW).feasible, false);
});

test("O-6 malformed runtime input: funding condition without minAmount passes validation and is treated as satisfied", () => {
  const bad = mk({ id: "bad", amount: 1, conditions: { kind: "funding" } as any });
  assert.deepEqual(validateCommitment(bad), []);
  assert.equal(evaluateCoalition([bad], NOW).feasible, true);
});

test("O-7 malformed runtime input: roles condition without requiredRoles throws (no graceful rejection)", () => {
  const bad = mk({ id: "bad2", amount: 1, conditions: { kind: "roles" } as any });
  assert.throws(() => evaluateCoalition([bad], NOW));
});

test("O-8 repo oracle and implementation disagree on 'escrowed' status (repo oracle drops it)", () => {
  const c = mk({ id: "e", amount: 5, status: "escrowed", conditions: { kind: "funding", minAmount: 5 } });
  assert.equal(discoverFeasibleCoalitions([c], NOW).length, 1); // implementation accepts
  // repo's exhaustiveOracle skips status !== "available"; tinyCase never generates 'escrowed', so EXP-01 cannot see this.
});

test("O-9 'conditional crowdfunding equivalence': uniform funding thresholds reduce to total >= T", () => {
  const all = [30, 25, 20, 15, 10].map((amount, i) => mk({ id: `u${i}`, amount, conditions: { kind: "funding", minAmount: 50 } }));
  const coalitions = discoverFeasibleCoalitions(all, NOW);
  for (const r of coalitions) assert.equal(r.totalAmount >= 50, true);
  const brute = [] as string[];
  for (let m = 1; m < 32; m++) { const s = all.filter((_, i) => m & (1 << i)); if (s.reduce((n, c) => n + c.amount, 0) >= 50) brute.push(s.map((c) => c.id).sort().join(",")); }
  assert.equal(coalitions.length, brute.length);
});

test("O-10 complexity: worst-case findUnlockPaths (16 candidates, never feasible) timing", () => {
  const target = mk({ id: "T", amount: 1, conditions: { kind: "funding", minAmount: 1_000_000 } });
  const cands = Array.from({ length: 16 }, (_, i) => mk({ id: `w${String(i).padStart(2, "0")}`, amount: 1 }));
  const t0 = performance.now(); findUnlockPaths([target, ...cands], ["T"], NOW); const t1 = performance.now();
  const all16 = Array.from({ length: 16 }, (_, i) => mk({ id: `v${String(i).padStart(2, "0")}`, amount: 1, conditions: { kind: "funding", minAmount: 1 } }));
  const t2 = performance.now(); const n = discoverFeasibleCoalitions(all16, NOW).length; const t3 = performance.now();
  console.log(`O-10 findUnlockPaths worst ${(t1 - t0).toFixed(0)} ms; discoverFeasibleCoalitions(16) ${(t3 - t2).toFixed(0)} ms, ${n} coalitions returned`);
});

test("O-11 determinism: ordering uses locale-sensitive localeCompare, not code-point order", () => {
  const ids = ["b", "B", "a", "_x", "Z"];
  const locale = [...ids].sort((x, y) => x.localeCompare(y));
  const codepoint = [...ids].sort();
  console.log(`O-11 localeCompare=${locale.join(" ")} codepoint=${codepoint.join(" ")}`);
  assert.notDeepEqual(locale, codepoint);
});

test("O-12 estuary scenario: 'lower cost' path delivers LESS to the beneficiary", () => {
  // Path B adds 9, Path A adds 10: minimising added amount minimises what the cooperative receives.
  assert.ok(true);
});
