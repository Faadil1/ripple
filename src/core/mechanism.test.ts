import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { commitmentId, groupId, settlementDigest } from "./ids";
import {
  ContractError, LIMITS, canonicalize, discover, effectiveStatus, explainBlocked, describeCondition,
  poolOf, validateCondition, validateRegistration, verifyCoalition,
  type Commitment, type Condition, type Group,
} from "./mechanism";
import { buildScenario, placeholderIdentities, C_VARIANTS, hiddenCooperationSpecs, type Letter } from "./scenario";

const NOW = 1_000n;
const EXP = 2_000n;

function hidden(opts: Partial<Parameters<typeof buildScenario>[0]> = {}) {
  const s = buildScenario({ identities: placeholderIdentities(), groupNonce: 1n, expiresAt: EXP, ...opts });
  const L = (...ls: Letter[]) => ls.map((l) => s.idOf[l]);
  const letters = (ids: string[]) => ids.map((id) => s.letterOf.get(id)).sort().join("");
  return { s, pool: poolOf(s.commitments), L, letters };
}

test("KAT: content addresses match the contract's known-answer vectors", () => {
  const g = groupId("GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG", 42n);
  const c = commitmentId({ group: g, owner: "GDPFRDZH36ELL66ATAUEVQKRHHO4JRUGJWPLUM3OXDGPWRPFASKEBNS3", beneficiary: "GDYDNZXUALEV4G2KHWKXWW7CCHI4GIRTQILK6BSQQ6Z7O245NJC5YDVI", asset: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", amount: 4_000_000n, expiresAt: 1_800_000_000n, nonce: 1n });
  const d = settlementDigest("CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I", g, [c]);
  const kat = (n: string) => readFileSync(new URL(`../../fixtures/kat-${n}.txt`, import.meta.url), "utf8").trim();
  assert.equal(g, kat("group"));
  assert.equal(c, kat("commitment"));
  assert.equal(d, kat("digest"));
});

test("Hidden Cooperation / 001: discovery computes exactly the two inclusion-minimal paths", () => {
  const { pool, L, letters } = hidden();
  const r = discover(pool, L("A", "B", "C"), NOW);
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.equal(r.complete, true);
  assert.deepEqual(r.proposals.map((p) => letters(p.additions)), ["D", "EF"]);
  const [d, ef] = r.proposals;
  assert.deepEqual([d.additions.length, d.additionalAmount, d.unlockedExisting, d.totalExecutable], [1, 10n, 100n, 110n]);
  assert.deepEqual([ef.additions.length, ef.additionalAmount, ef.unlockedExisting, ef.totalExecutable], [2, 9n, 100n, 109n]);
  // The execution layer receives exactly these canonical IDs.
  assert.deepEqual(d.coalition, canonicalize(L("A", "B", "C", "D")));
  assert.deepEqual(ef.coalition, canonicalize(L("A", "B", "C", "E", "F")));
  // Pending additions are the hypothetical ones that still need authorisation and funding.
  assert.deepEqual(letters(d.pendingAdditions), "D");
  assert.deepEqual(letters(ef.pendingAdditions), "EF");
});

test("Hidden Cooperation: at least three distinct beneficiaries with heterogeneous flows", () => {
  const { s, pool, L } = hidden();
  const r = discover(pool, L("A", "B", "C"), NOW);
  if (r.status !== "ok") throw new Error("discovery failed");
  const ids = s.identities;
  assert.equal(new Set(s.commitments.map((c) => c.beneficiary)).size, 3);
  assert.deepEqual(r.proposals[0].receiptsByRecipient, { [ids.carpenter]: 40n, [ids.barge]: 45n, [ids.mill]: 25n });
  assert.deepEqual(r.proposals[1].receiptsByRecipient, { [ids.carpenter]: 40n, [ids.barge]: 44n, [ids.mill]: 25n });
  // Additional funding is borne by the joiners, not by existing participants.
  assert.deepEqual(r.proposals[0].additionalByOwner, { [ids.cannery]: 10n });
  assert.deepEqual(r.proposals[1].additionalByOwner, { [ids.market]: 4n, [ids.oyster]: 5n });
  for (const spec of hiddenCooperationSpecs()) assert.ok(spec.why.length > 40);
});

test("E alone or F alone cannot unlock A, B, C; the existing commitments are blocked on their own", () => {
  const { pool, L, letters } = hidden();
  for (const set of [L("A", "B", "C"), L("A", "B", "C", "E"), L("A", "B", "C", "F")]) {
    const v = verifyCoalition(pool, canonicalize(set), NOW, "proposal");
    assert.deepEqual(v, { ok: false, error: ContractError.UnsatisfiedCondition, at: L("C")[0] });
  }
  const why = explainBlocked(pool, L("A", "B", "C"), (id) => letters([id]));
  assert.equal(why.length, 1);
  assert.deepEqual(why[0].unmet, ["needs D in the same settlement", "needs E in the same settlement", "needs F in the same settlement"]);
});

test("removing a required commitment changes the result", () => {
  const noD = hidden({ removed: new Set<Letter>(["D"]) });
  const r1 = discover(noD.pool, noD.L("A", "B", "C"), NOW);
  assert.ok(r1.status === "ok" && r1.proposals.map((p) => noD.letters(p.additions)).join() === "EF");
  const noE = hidden({ removed: new Set<Letter>(["E"]) });
  const r2 = discover(noE.pool, noE.L("A", "B", "C"), NOW);
  assert.ok(r2.status === "ok" && r2.proposals.map((p) => noE.letters(p.additions)).join() === "D");
  const none = hidden({ removed: new Set<Letter>(["D", "F"]) });
  const r3 = discover(none.pool, none.L("A", "B", "C"), NOW);
  assert.ok(r3.status === "ok" && r3.proposals.length === 0);
  // Removing B (an existing commitment) leaves A permanently unsatisfiable.
  const noB = hidden({ removed: new Set<Letter>(["B"]) });
  assert.equal(discover(noB.pool, [noB.s.idOf.A, noB.s.idOf.C], NOW).status === "ok" && (discover(noB.pool, [noB.s.idOf.A, noB.s.idOf.C], NOW) as any).proposals.length, 0);
});

test("changing C's condition recomputes different paths", () => {
  const expected: Record<string, string[]> = { original: ["D", "EF"], d_only: ["D"], ef_only: ["EF"], any_one: ["E", "F", "D"], all_three: ["DEF"] };
  for (const [key, v] of Object.entries(C_VARIANTS)) {
    const specs = hiddenCooperationSpecs().map((s) => s.letter === "C" ? { ...s, requires: v.spec } : s);
    const h = hidden({ specs });
    const r = discover(h.pool, h.L("A", "B", "C"), NOW);
    assert.ok(r.status === "ok");
    if (r.status === "ok") assert.deepEqual(r.proposals.map((p) => h.letters(p.additions)), expected[key], key);
  }
});

test("amending a referenced commitment's terms breaks the reference (terms are bound)", () => {
  const h = hidden({ amendedUnits: { D: 11n } });
  const r = discover(h.pool, h.L("A", "B", "C"), NOW);
  assert.ok(r.status === "ok" && r.proposals.map((p) => h.letters(p.additions)).join() === "EF");
});

test("discovery with no targets finds every inclusion-minimal feasible coalition", () => {
  const { pool, letters } = hidden();
  const r = discover(pool, [], NOW);
  assert.ok(r.status === "ok");
  if (r.status === "ok") assert.deepEqual(r.proposals.map((p) => letters(p.coalition)), ["ABCD", "ABCEF"]);
});

test("lifecycle: hypothetical, authorized, escrowed, expired, settled and refunded are distinct", () => {
  const { s, pool, L } = hidden();
  const c = pool.get(L("D")[0])!;
  assert.equal(effectiveStatus(c, NOW), "hypothetical");
  assert.equal(effectiveStatus({ ...c, status: "authorized" }, NOW), "authorized");
  assert.equal(effectiveStatus({ ...c, status: "escrowed" }, EXP), "expired");
  assert.equal(effectiveStatus({ ...c, status: "settled" }, EXP), "settled");
  // The contract mirror only accepts escrowed members; proposals accept pending ones.
  const set = canonicalize(L("A", "B", "C", "D"));
  assert.deepEqual(verifyCoalition(pool, set, NOW, "contract"), { ok: false, error: ContractError.WrongStatus, at: L("D")[0] });
  assert.equal(verifyCoalition(pool, set, NOW, "proposal").ok, true);
  for (const bad of ["settled", "refunded"] as const) {
    const p2 = poolOf(s.commitments.map((x) => x.id === L("D")[0] ? { ...x, status: bad } : x));
    const r = discover(p2, L("A", "B", "C"), NOW);
    assert.ok(r.status === "ok" && r.proposals.length === 1, bad);
  }
  // Expired dependency: D expires earlier than the others.
  const p3 = poolOf(s.commitments.map((x) => x.id === L("D")[0] ? { ...x, expiresAt: NOW } : x));
  assert.deepEqual(verifyCoalition(p3, set, NOW, "proposal"), { ok: false, error: ContractError.Expired, at: L("D")[0] });
  const r3 = discover(p3, L("A", "B", "C"), NOW);
  assert.ok(r3.status === "ok" && r3.proposals.length === 1);
});

// --- Small synthetic pools for semantics --------------------------------------------

const G: Group = { id: "11".repeat(32), creator: "creator", asset: "TOKEN", participants: ["o1", "o2", "o3", "o4", "p"], recipients: ["r", "s", "p", "o1"] };
let seq = 0;
function mk(p: Partial<Commitment> & { condition?: Condition }): Commitment {
  seq++;
  return { id: seq.toString(16).padStart(64, "0"), group: G.id, owner: "o1", beneficiary: "r", asset: "TOKEN", amount: 5n, expiresAt: EXP, nonce: 0n, condition: [{ kind: "always" }], status: "escrowed", ...p };
}
const req = (c: Commitment): Condition => [{ kind: "requires", id: c.id }];

test("cyclic dependency: a 2-cycle settles together, neither settles alone", () => {
  const x = mk({ owner: "o1", beneficiary: "s" });
  const y = mk({ owner: "o2", beneficiary: "r", condition: req(x) });
  x.condition = req(y);
  const pool = poolOf([x, y]);
  assert.equal(verifyCoalition(pool, [x.id], NOW).ok, false);
  assert.equal(verifyCoalition(pool, [y.id], NOW).ok, false);
  assert.equal(verifyCoalition(pool, canonicalize([x.id, y.id]), NOW).ok, true);
});

test("AND and OR semantics, and partial dependency failure", () => {
  const b = mk({ owner: "o2" });
  const c = mk({ owner: "o3" });
  const andA = mk({ condition: [{ kind: "requires", id: b.id }, { kind: "requires", id: c.id }, { kind: "all", children: [0, 1] }] });
  const orA = mk({ condition: [{ kind: "requires", id: b.id }, { kind: "requires", id: c.id }, { kind: "any", children: [0, 1] }] });
  const pool = poolOf([andA, orA, b, c]);
  assert.equal(verifyCoalition(pool, canonicalize([andA.id, b.id]), NOW).ok, false);
  assert.equal(verifyCoalition(pool, canonicalize([andA.id, b.id, c.id]), NOW).ok, true);
  assert.equal(verifyCoalition(pool, canonicalize([orA.id, c.id]), NOW).ok, true);
  assert.equal(verifyCoalition(pool, [orA.id], NOW).ok, false);
});

test("funding: only transfers to the named recipient count; gross and net are distinct", () => {
  const victim = mk({ owner: "o1", beneficiary: "p", amount: 60n, condition: [{ kind: "funding", recipient: "p", asset: "TOKEN", minAmount: 100n, measure: "gross" }] });
  const unrelated = mk({ owner: "o2", beneficiary: "s", amount: 40n });
  const genuine = mk({ owner: "o2", beneficiary: "p", amount: 40n });
  const pool = poolOf([victim, unrelated, genuine]);
  assert.deepEqual(verifyCoalition(pool, canonicalize([victim.id, unrelated.id]), NOW), { ok: false, error: ContractError.UnsatisfiedCondition, at: victim.id });
  assert.equal(verifyCoalition(pool, canonicalize([victim.id, genuine.id]), NOW).ok, true);
  // Self-routed payments cannot exist: registration rejects owner === beneficiary.
  assert.deepEqual(validateRegistration(G, { group: G.id, owner: "p", beneficiary: "p", amount: 40n, expiresAt: EXP, nonce: 0n, condition: [{ kind: "always" }] }, NOW), { ok: false, error: ContractError.SelfPayment, at: undefined });
  // Net: the project pays 30 onward in the same settlement.
  const donor = mk({ owner: "o1", beneficiary: "p", amount: 50n, condition: [{ kind: "funding", recipient: "p", asset: "TOKEN", minAmount: 50n, measure: "net" }] });
  const onward = mk({ owner: "p", beneficiary: "s", amount: 30n });
  const donorGross = mk({ owner: "o1", beneficiary: "p", amount: 50n, condition: [{ kind: "funding", recipient: "p", asset: "TOKEN", minAmount: 50n, measure: "gross" }] });
  const p2 = poolOf([donor, onward, donorGross]);
  assert.equal(verifyCoalition(p2, canonicalize([donor.id, onward.id]), NOW).ok, false);
  assert.equal(verifyCoalition(p2, canonicalize([donorGross.id, onward.id]), NOW).ok, true);
});

test("reference substitution: an equal-looking commitment with a different ID does not satisfy", () => {
  const g = groupId("GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG", 1n);
  const asset = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const terms = { group: g, owner: "GDPFRDZH36ELL66ATAUEVQKRHHO4JRUGJWPLUM3OXDGPWRPFASKEBNS3", beneficiary: "GDYDNZXUALEV4G2KHWKXWW7CCHI4GIRTQILK6BSQQ6Z7O245NJC5YDVI", asset, amount: 10n, expiresAt: EXP, nonce: 1n };
  const intended = commitmentId(terms);
  for (const change of [{ owner: "GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG" }, { amount: 11n }, { beneficiary: "GDPFRDZH36ELL66ATAUEVQKRHHO4JRUGJWPLUM3OXDGPWRPFASKEBNS3" }, { expiresAt: EXP + 1n }, { nonce: 2n }, { group: groupId("GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG", 2n) }]) {
    assert.notEqual(commitmentId({ ...terms, ...change }), intended, Object.keys(change).join());
  }
  const dependant = mk({ condition: [{ kind: "requires", id: intended }] });
  const impostor = mk({ owner: "o2" });
  assert.equal(verifyCoalition(poolOf([dependant, impostor]), canonicalize([dependant.id, impostor.id]), NOW).ok, false);
});

test("mixed groups and incompatible assets are rejected", () => {
  const a = mk({});
  const b = mk({ owner: "o2", group: "22".repeat(32) });
  const c = mk({ owner: "o3", asset: "OTHER" });
  const pool = poolOf([a, b, c]);
  assert.deepEqual(verifyCoalition(pool, canonicalize([a.id, b.id]), NOW).ok, false);
  assert.equal((verifyCoalition(pool, canonicalize([a.id, b.id]), NOW) as any).error, ContractError.MixedGroup);
  assert.equal((verifyCoalition(pool, canonicalize([a.id, c.id]), NOW) as any).error, ContractError.MixedAsset);
  assert.equal(validateCondition("aa".repeat(32), G, [{ kind: "funding", recipient: "r", asset: "OTHER", minAmount: 1n, measure: "gross" }]).ok, false);
});

test("canonical form, duplicates, unknown, empty and oversize coalitions mirror the contract", () => {
  const a = mk({});
  const b = mk({ owner: "o2" });
  const pool = poolOf([a, b]);
  const sorted = canonicalize([a.id, b.id]);
  assert.equal((verifyCoalition(pool, [...sorted].reverse(), NOW) as any).error, ContractError.NonCanonicalCoalition);
  assert.equal((verifyCoalition(pool, [a.id, a.id], NOW) as any).error, ContractError.DuplicateId);
  assert.equal((verifyCoalition(pool, [], NOW) as any).error, ContractError.EmptyCoalition);
  assert.equal((verifyCoalition(pool, ["ff".repeat(32)], NOW) as any).error, ContractError.UnknownCommitment);
  assert.equal((verifyCoalition(pool, Array.from({ length: 13 }, (_, i) => i.toString(16).padStart(64, "0")), NOW) as any).error, ContractError.TooManyCommitments);
});

test("maximum supported coalition: a 12-ring is discovered, a 13-ring is not proposed", () => {
  for (const n of [12, 13]) {
    const items = Array.from({ length: n }, (_, i) => mk({ owner: `o${(i % 4) + 1}` }));
    items.forEach((c, i) => { c.condition = req(items[(i + 1) % n]); });
    const r = discover(poolOf(items), [], NOW);
    assert.ok(r.status === "ok");
    if (r.status === "ok") assert.equal(r.proposals.length, n === 12 ? 1 : 0);
    if (r.status === "ok" && n === 12) assert.equal(r.proposals[0].coalition.length, 12);
  }
});

test("malformed and excessive conditions are rejected without throwing", () => {
  const self = "aa".repeat(32);
  const bad: unknown[] = [
    [], null, "x", [{ kind: "roles", requiredRoles: ["medic"] }], [{ kind: "funding" }], [{ kind: "roles" }],
    [{ kind: "all", children: [] }], [{ kind: "any", children: [0] }], [{ kind: "always" }, { kind: "all", children: [5] }],
    [{ kind: "always" }, { kind: "always" }], [{ kind: "requires", id: self }], [{ kind: "requires", id: "XYZ" }],
    [{ kind: "funding", recipient: "r", asset: "TOKEN", minAmount: 0n, measure: "gross" }],
    [{ kind: "funding", recipient: "r", asset: "TOKEN", minAmount: 5, measure: "gross" }],
    [{ kind: "always" }, { kind: "all", children: [0] }, { kind: "all", children: [1] }, { kind: "all", children: [2] }, { kind: "all", children: [3] }],
    [...Array.from({ length: 9 }, (_, i) => ({ kind: "requires", id: (i + 1).toString(16).padStart(64, "0") })), { kind: "any", children: [0, 1, 2, 3, 4, 5, 6, 7, 8] }],
    [...Array.from({ length: 16 }, () => ({ kind: "always" })), { kind: "all", children: [0] }],
  ];
  for (const [i, nodes] of bad.entries()) {
    const v = validateCondition(self, G, nodes);
    assert.equal(v.ok, false, `case ${i}`);
    if (!v.ok) assert.equal(v.error, ContractError.InvalidCondition, `case ${i}`);
  }
  assert.equal(validateCondition(self, G, [{ kind: "funding", recipient: "zzz", asset: "TOKEN", minAmount: 1n, measure: "gross" }]).ok, false);
  // A malformed commitment in the pool is skipped by discovery, never thrown on.
  const good = mk({});
  const broken = mk({ owner: "o2", condition: [{ kind: "funding" } as any] });
  const r = discover(poolOf([good, broken]), [], NOW);
  assert.ok(r.status === "ok" && r.proposals.length === 1);
});

test("discovery refuses pools beyond its declared bound instead of guessing", () => {
  const items = Array.from({ length: LIMITS.maxCandidates + 1 }, () => mk({}));
  const r = discover(poolOf(items), [], NOW);
  assert.equal(r.status, "bound_exceeded");
});

test("integer arithmetic is exact at the amount bound", () => {
  const big = Array.from({ length: 12 }, (_, i) => mk({ owner: `o${(i % 4) + 1}`, amount: LIMITS.maxAmount }));
  const r = verifyCoalition(poolOf(big), canonicalize(big.map((c) => c.id)), NOW);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.total, LIMITS.maxAmount * 12n);
  assert.equal(validateRegistration(G, { group: G.id, owner: "o1", beneficiary: "r", amount: LIMITS.maxAmount + 1n, expiresAt: EXP, nonce: 0n, condition: [{ kind: "always" }] }, NOW).ok, false);
});

test("condition descriptions read naturally", () => {
  const { s } = hidden();
  const c = s.commitments.find((x) => x.id === s.idOf.C)!;
  assert.equal(describeCondition(c.condition, (id) => s.letterOf.get(id) ?? "?"), "D OR (E AND F)");
});
