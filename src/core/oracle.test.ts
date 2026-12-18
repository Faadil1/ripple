// Independent exhaustive oracle for the Phase 4C predicate language.
//
// Written from the specification (docs/mechanism.md), not from mechanism.ts: conditions
// are converted to recursive trees and evaluated top-down, coalition validity is checked
// with set operations, every subset is enumerated without pruning, and minimality is
// checked by explicit pairwise subset comparison. Only feasibility is compared, not
// error codes (those are covered by the contract equivalence fixture).

import { test } from "node:test";
import assert from "node:assert/strict";
import { discover, poolOf, type Commitment, type Lifecycle, type Node } from "./mechanism";

type Tree =
  | { t: "T" }
  | { t: "R"; id: string }
  | { t: "F"; rcp: string; asset: string; min: bigint; net: boolean }
  | { t: "&" | "|"; kids: Tree[] };

function structurallyValid(self: string, nodes: Node[]): boolean {
  if (nodes.length < 1 || nodes.length > 16) return false;
  const depthOf = (i: number): number => {
    const n = nodes[i];
    return n.kind === "all" || n.kind === "any" ? 1 + Math.max(...n.children.map(depthOf)) : 1;
  };
  let refs = 0, funds = 0;
  const reached = new Set<number>([nodes.length - 1]);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.kind === "requires") { refs++; if (n.id === self) return false; }
    if (n.kind === "funding") { funds++; if (n.minAmount <= 0n) return false; }
    if (n.kind === "all" || n.kind === "any") {
      if (n.children.length < 1 || n.children.length > 8 || n.children.some((c) => c >= i || c < 0)) return false;
      if (reached.has(i)) n.children.forEach((c) => reached.add(c));
    }
  }
  if (refs > 8 || funds > 4 || reached.size !== nodes.length) return false;
  return depthOf(nodes.length - 1) <= 4;
}

function toTree(nodes: Node[], i = nodes.length - 1): Tree {
  const n = nodes[i];
  switch (n.kind) {
    case "always": return { t: "T" };
    case "requires": return { t: "R", id: n.id };
    case "funding": return { t: "F", rcp: n.recipient, asset: n.asset, min: n.minAmount, net: n.measure === "net" };
    case "all": return { t: "&", kids: n.children.map((c) => toTree(nodes, c)) };
    case "any": return { t: "|", kids: n.children.map((c) => toTree(nodes, c)) };
  }
}

function holds(t: Tree, members: Commitment[]): boolean {
  switch (t.t) {
    case "T": return true;
    case "R": return members.some((m) => m.id === t.id);
    case "&": return t.kids.every((k) => holds(k, members));
    case "|": return t.kids.some((k) => holds(k, members));
    case "F": {
      const inflow = members.filter((m) => m.asset === t.asset && m.beneficiary === t.rcp && m.owner !== t.rcp).reduce((s, m) => s + m.amount, 0n);
      const outflow = members.filter((m) => m.asset === t.asset && m.owner === t.rcp && m.beneficiary !== t.rcp).reduce((s, m) => s + m.amount, 0n);
      return (t.net ? inflow - outflow : inflow) >= t.min;
    }
  }
}

const PENDING: Lifecycle[] = ["hypothetical", "authorized", "escrowed"];

function oracle(all: Commitment[], targets: string[], now: bigint): string[] | "bound" | "invalid" {
  const byId = new Map(all.map((c) => [c.id, c]));
  const T = targets.map((id) => byId.get(id));
  if (T.some((c) => !c || !PENDING.includes(c.status) || c.expiresAt <= now || !structurallyValid(c.id, c.condition))) return "invalid";
  if (new Set(T.map((c) => c!.group)).size > 1) return "invalid";
  const group = T[0]?.group;
  const cand = all.filter((c) => !targets.includes(c.id) && PENDING.includes(c.status) && c.expiresAt > now && (group === undefined || c.group === group) && structurallyValid(c.id, c.condition));
  if (cand.length > 16) return "bound";
  const feasible: Set<string>[] = [];
  for (let m = 0; m < 2 ** cand.length; m++) {
    const add = cand.filter((_, i) => Math.floor(m / 2 ** i) % 2 === 1);
    const members = [...(T as Commitment[]), ...add];
    if (members.length === 0 || members.length > 12) continue;
    if (new Set(members.map((c) => c.group)).size !== 1 || new Set(members.map((c) => c.asset)).size !== 1) continue;
    if (members.every((c) => holds(toTree(c.condition), members))) feasible.push(new Set(add.map((c) => c.id)));
  }
  const minimal = feasible.filter((s) => !feasible.some((o) => o.size < s.size && [...o].every((x) => s.has(x))));
  return minimal.map((s) => [...s].sort().join(",")).sort();
}

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

function randomPool(seed: number, n: number): { all: Commitment[]; targets: string[] } {
  const r = rng(seed);
  const parties = ["p0", "p1", "p2", "p3", "p4"];
  const ids = Array.from({ length: n }, (_, i) => ((seed * 131 + i * 7919) % 65_521).toString(16).padStart(4, "0") + i.toString(16).padStart(60, "0"));
  const all: Commitment[] = ids.map((id) => {
    const owner = parties[Math.floor(r() * 5)];
    let beneficiary = parties[Math.floor(r() * 5)];
    if (beneficiary === owner) beneficiary = parties[(parties.indexOf(owner) + 1) % 5];
    const nodes: Node[] = [];
    const leaf = (): number => {
      const x = r();
      if (x < 0.15) nodes.push({ kind: "always" });
      else if (x < 0.75) nodes.push({ kind: "requires", id: r() < 0.05 ? "ee".repeat(32) : ids[Math.floor(r() * n)] });
      else nodes.push({ kind: "funding", recipient: parties[Math.floor(r() * 5)], asset: "A", minAmount: BigInt(1 + Math.floor(r() * 25)), measure: r() < 0.5 ? "gross" : "net" });
      return nodes.length - 1;
    };
    const tree = (d: number): number => {
      if (d >= 3 || r() < 0.45) return leaf();
      const kids = Array.from({ length: 1 + Math.floor(r() * 3) }, () => tree(d + 1));
      nodes.push({ kind: r() < 0.5 ? "all" : "any", children: kids });
      return nodes.length - 1;
    };
    tree(1);
    const statusRoll = r();
    const status: Lifecycle = statusRoll < 0.4 ? "escrowed" : statusRoll < 0.65 ? "hypothetical" : statusRoll < 0.85 ? "authorized" : statusRoll < 0.93 ? "settled" : "refunded";
    return { id, group: r() < 0.92 ? "g" : "h", owner, beneficiary, asset: r() < 0.97 ? "A" : "B", amount: BigInt(1 + Math.floor(r() * 12)), expiresAt: r() < 0.9 ? 2_000n : 1_000n, nonce: 0n, condition: nodes, status };
  });
  const k = Math.floor(r() * 4);
  const targets = all.slice(0, Math.min(k, n)).map((c) => c.id);
  return { all, targets };
}

test("ORACLE: discover() equals the independent exhaustive oracle on 2,000 randomized pools", () => {
  let compared = 0, nonEmpty = 0, proposals = 0, invalid = 0, bound = 0;
  for (let seed = 1; seed <= 2_000; seed++) {
    const n = 1 + (seed % 12);
    const { all, targets } = randomPool(seed, n);
    const want = oracle(all, targets, 1_000n);
    const got = discover(poolOf(all), targets, 1_000n);
    if (want === "invalid") { assert.equal(got.status, "invalid_targets", `seed ${seed}`); invalid++; continue; }
    if (want === "bound") { assert.equal(got.status, "bound_exceeded", `seed ${seed}`); bound++; continue; }
    assert.equal(got.status, "ok", `seed ${seed}`);
    if (got.status !== "ok") continue;
    assert.deepEqual(got.proposals.map((p) => p.additions.join(",")).sort(), want, `seed ${seed}`);
    for (const p of got.proposals) {
      const items = p.coalition.map((id) => all.find((c) => c.id === id)!);
      assert.equal(p.totalExecutable, items.reduce((s, c) => s + c.amount, 0n));
      assert.equal(p.additionalAmount + p.unlockedExisting, p.totalExecutable);
    }
    compared++; proposals += want.length; if (want.length) nonEmpty++;
  }
  console.log(`ORACLE pools=2000 compared=${compared} withPaths=${nonEmpty} proposals=${proposals} invalidTargets=${invalid} boundExceeded=${bound}`);
  assert.ok(nonEmpty > 200, "generator must produce enough feasible cases");
});

test("ORACLE: larger pools (14 to 17 commitments) agree too", () => {
  let nonEmpty = 0;
  for (let seed = 5_001; seed <= 5_040; seed++) {
    const { all, targets } = randomPool(seed, 13 + (seed % 4) + 1);
    const want = oracle(all, targets, 1_000n);
    const got = discover(poolOf(all), targets, 1_000n);
    if (want === "invalid" || want === "bound") continue;
    assert.equal(got.status, "ok");
    if (got.status === "ok") assert.deepEqual(got.proposals.map((p) => p.additions.join(",")).sort(), want, `seed ${seed}`);
    if (want.length) nonEmpty++;
  }
  console.log(`ORACLE large pools=40 withPaths=${nonEmpty}`);
});
