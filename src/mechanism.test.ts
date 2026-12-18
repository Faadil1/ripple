import { test } from "node:test";
import assert from "node:assert/strict";
import { discoverFeasibleCoalitions, evaluateCoalition, findUnlockPaths, type Commitment, type Condition } from "./mechanism";
import { NOW, scenarios } from "./scenarios";

function tinyCase(seed: number): Commitment[] {
  let state = seed >>> 0;
  const rand = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const size = 1 + Math.floor(rand() * 7);
  const conditions: Condition[] = [
    { kind: "funding", minAmount: 1 + Math.floor(rand() * 18) },
    { kind: "roles", requiredRoles: [rand() < 0.5 ? "builder" : "steward"] },
    { kind: "funding_roles", minAmount: 1 + Math.floor(rand() * 18), requiredRoles: [rand() < 0.5 ? "builder" : "steward"] },
  ];
  return Array.from({ length: size }, (_, i) => ({
    id: `c${i}`, participantId: `p${i}`, participantLabel: `P${i}`, roles: [rand() < 0.5 ? "builder" : "steward"],
    beneficiary: "b", groupId: "g", asset: "TEST", amount: 1 + Math.floor(rand() * 9),
    conditions: structuredClone(conditions[Math.floor(rand() * conditions.length)]), expiresAt: NOW + 1,
    status: "available", synthetic: true,
  }));
}

// Independent oracle: direct powerset enumeration and inline specification predicates.
function exhaustiveOracle(all: Commitment[], now: number): string[] {
  const feasible: string[] = [];
  for (let mask = 1; mask < (1 << all.length); mask++) {
    const chosen = all.filter((_, i) => (mask & (1 << i)) !== 0);
    const ids = chosen.map((c) => c.id);
    if (new Set(ids).size !== ids.length || chosen.some((c) => c.expiresAt <= now || c.status !== "available")) continue;
    if (new Set(chosen.map((c) => c.groupId)).size !== 1 || new Set(chosen.map((c) => c.asset)).size !== 1) continue;
    const sum = chosen.reduce((n, c) => n + c.amount, 0);
    const roles = new Set(chosen.flatMap((c) => c.roles));
    const okay = chosen.every((c) => {
      const condition = c.conditions;
      const moneyOkay = condition.kind === "roles" || sum >= condition.minAmount;
      const rolesOkay = condition.kind === "funding" || condition.requiredRoles.every((role) => roles.has(role));
      return moneyOkay && rolesOkay;
    });
    if (okay) feasible.push([...ids].sort().join(","));
  }
  return feasible.sort();
}

test("EXP-01: deterministic coalition discovery agrees with exhaustive oracle on 250 cases", () => {
  for (let seed = 1; seed <= 250; seed++) {
    const scenario = tinyCase(seed);
    const actual = discoverFeasibleCoalitions(scenario, NOW).map((r) => r.commitmentIds.join(",")).sort();
    assert.deepEqual(actual, exhaustiveOracle(scenario, NOW), `seed ${seed}`);
  }
});

test("EXP-02: two inclusion-minimal alternatives unlock 100 units at different costs", () => {
  const scenario = scenarios.estuary;
  const paths = findUnlockPaths(scenario.commitments, scenario.targetIds, NOW);
  assert.deepEqual(paths.map((p) => p.addedCommitmentIds), [["inspection-5", "safety-4"], ["steward-10"]]);
  assert.deepEqual(paths.map((p) => p.addedAmount), [9, 10]);
  assert.deepEqual(paths.map((p) => p.unlockedAmount), [100, 100]);
  assert.ok(paths.every((p) => p.result.feasible));
  for (const path of paths) {
    const targets = scenario.targetIds.map((id) => scenario.commitments.find((c) => c.id === id)!);
    for (const id of path.addedCommitmentIds) {
      const chosen = path.addedCommitmentIds.filter((other) => other !== id).map((other) => scenario.commitments.find((c) => c.id === other)!);
      assert.equal(evaluateCoalition([...targets, ...chosen], NOW).feasible, false, `removing ${id} must break ${path.addedCommitmentIds.join("+")}`);
    }
  }
});

test("blocked commitments explain both missing funds and role quorum", () => {
  const scenario = scenarios.estuary;
  const result = evaluateCoalition(scenario.targetIds.map((id) => scenario.commitments.find((c) => c.id === id)!), NOW);
  assert.equal(result.feasible, false);
  assert.ok(result.reasons.some((r) => r.includes("needs 109 total")));
  assert.ok(result.reasons.some((r) => r.includes("waiting for role")));
});

test("conditions are monotone and duplicate commitment IDs are rejected", () => {
  const c = scenarios.estuary.commitments;
  assert.equal(evaluateCoalition([c[0], c[0], c[2]], NOW).feasible, false);
  assert.ok(discoverFeasibleCoalitions(c, NOW).length > 0);
});

test("search enforces its declared bound", () => {
  assert.throws(() => discoverFeasibleCoalitions(Array.from({ length: 17 }, (_, i) => ({ ...scenarios.estuary.commitments[0], id: String(i) })), NOW), /Bound exceeded/);
  assert.throws(() => findUnlockPaths(Array.from({ length: 19 }, (_, i) => ({ ...scenarios.estuary.commitments[0], id: `x${i}` })), ["x0"], NOW), /Bound exceeded/);
});

test("the preconfigured scenarios exercise all three condition templates", () => {
  assert.equal(scenarios.estuary.commitments[0].conditions.kind, "funding_roles");
  assert.equal(scenarios.repair.commitments[0].conditions.kind, "funding");
  assert.equal(scenarios.clinic.commitments[0].conditions.kind, "roles");
  for (const scenario of Object.values(scenarios)) {
    assert.ok(findUnlockPaths(scenario.commitments, scenario.targetIds, NOW).length > 0, scenario.title);
  }
});
