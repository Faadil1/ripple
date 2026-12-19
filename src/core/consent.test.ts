// Phase 4D: condition-bound consent. The settlement digest binds every coalition member's
// registered condition to its commitment ID. These tests cross-check the SDK encoder
// (ids.ts) against an independent XDR encoder and the contract's known-answer vectors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { settlementDigest, type BoundTerms } from "./ids";
import { referenceLegacyV1Digest, referenceSettlementDigest, strkeyPayload } from "./independent-xdr";
import { canonicalize, type Node } from "./mechanism";
import { buildScenario, placeholderIdentities, C_VARIANTS, hiddenCooperationSpecs, NATIVE_SAC_TESTNET, type Letter } from "./scenario";

const CONTRACT = "CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I";

type JsonNode = { kind: string; id?: string; recipient?: string; asset?: string; minAmount?: string; measure?: string; children?: number[] };
const fromJson = (n: JsonNode): Node => {
  switch (n.kind) {
    case "always": return { kind: "always" };
    case "requires": return { kind: "requires", id: n.id! };
    case "funding": return { kind: "funding", recipient: n.recipient!, asset: n.asset!, minAmount: BigInt(n.minAmount!), measure: n.measure as "gross" | "net" };
    default: return { kind: n.kind as "all" | "any", children: n.children! };
  }
};

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/kat-consent.json", import.meta.url), "utf8")) as {
  vectors: { name: string; contract: string; group: string; members: { id: string; condition: JsonNode[] }[]; digest: string }[];
  legacyV1: { contract: string; group: string; ids: string[]; digest: string };
};

test("KAT: SDK and independent encoders reproduce every consent vector (also checked by the contract)", () => {
  assert.ok(fixture.vectors.length >= 5);
  for (const v of fixture.vectors) {
    const members: BoundTerms[] = v.members.map((m) => ({ id: m.id, condition: m.condition.map(fromJson) }));
    assert.equal(settlementDigest(v.contract, v.group, members), v.digest, `SDK encoder, vector ${v.name}`);
    assert.equal(referenceSettlementDigest(v.contract, v.group, members), v.digest, `reference encoder, vector ${v.name}`);
  }
  const l = fixture.legacyV1;
  assert.equal(referenceLegacyV1Digest(l.contract, l.group, l.ids), l.digest);
  // The retired v1 vector is the Phase 4C known answer (fixtures/kat-digest.txt at 0deda01).
  assert.equal(l.digest, "161145ad4b2d7bdead288d0fb8137d3899556d18f44498b5ce7d7b94a7ceb9f0");
  const named = Object.fromEntries(fixture.vectors.map((v) => [v.name, v.digest]));
  assert.notEqual(named["all-node-types"], named["same-ids-different-condition"]);
  assert.notEqual(named["all-node-types"], named["swapped-bindings"]);
});

test("independent encoder rejects malformed strkeys", () => {
  assert.equal(strkeyPayload(CONTRACT).kind, "contract");
  assert.throws(() => strkeyPayload(CONTRACT.slice(0, -1) + (CONTRACT.endsWith("I") ? "J" : "I")), /checksum|length|character/);
});

function scenario(cVariant: keyof typeof C_VARIANTS = "original") {
  const specs = hiddenCooperationSpecs().map((s) => (s.letter === "C" ? { ...s, requires: C_VARIANTS[cVariant].spec } : s));
  return buildScenario({ identities: placeholderIdentities(), groupNonce: 1n, expiresAt: 2_000n, specs });
}
const terms = (s: ReturnType<typeof scenario>, letters: Letter[]): BoundTerms[] =>
  canonicalize(letters.map((l) => s.idOf[l])).map((id) => ({ id, condition: s.commitments.find((c) => c.id === id)!.condition }));

test("identical payment terms with a different condition keep the ID but change the digest", () => {
  const a = scenario("original");
  const b = scenario("any_one");
  for (const l of ["A", "B", "C", "D"] as Letter[]) assert.equal(a.idOf[l], b.idOf[l]);
  assert.notDeepEqual(a.commitments.find((c) => c.id === a.idOf.C)!.condition, b.commitments.find((c) => c.id === b.idOf.C)!.condition);
  const da = settlementDigest(CONTRACT, a.group.id, terms(a, ["A", "B", "C", "D"]));
  const db = settlementDigest(CONTRACT, b.group.id, terms(b, ["A", "B", "C", "D"]));
  assert.notEqual(da, db);
  assert.equal(da, referenceSettlementDigest(CONTRACT, a.group.id, terms(a, ["A", "B", "C", "D"])));
});

test("changing any member's condition, swapping bindings or reordering changes the digest", () => {
  const s = scenario();
  const base = terms(s, ["A", "B", "C", "E", "F"]);
  const d0 = settlementDigest(CONTRACT, s.group.id, base);
  const seen = new Set([d0]);
  for (let i = 0; i < base.length; i++) {
    const changed = base.map((t, j) => (j === i ? { ...t, condition: [...t.condition, { kind: "always" } as Node, { kind: "all", children: [t.condition.length - 1, t.condition.length] } as Node] } : t));
    const d = settlementDigest(CONTRACT, s.group.id, changed);
    assert.ok(!seen.has(d), `member ${i}`);
    seen.add(d);
  }
  const swapped = base.map((t, j) => (j === 0 ? { ...t, condition: base[1].condition } : j === 1 ? { ...t, condition: base[0].condition } : t));
  assert.notEqual(settlementDigest(CONTRACT, s.group.id, swapped), d0);
  assert.notEqual(settlementDigest(CONTRACT, s.group.id, [...base].reverse()), d0);
  // A different contract or group never shares consent either.
  assert.notEqual(settlementDigest("CBNTUFDAZR2KJXE7Q4PNDZ7GI2GRPOLY6O2VECC5V6JRV6PLGV3KOJDS", s.group.id, base), d0);
});

test("forward-reference substitution produces a different digest for the same coalition IDs", () => {
  const s = scenario();
  const base = terms(s, ["A", "B", "C", "D"]);
  const d0 = settlementDigest(CONTRACT, s.group.id, base);
  // C's reference to D is replaced by a reference to E (not in the coalition): same IDs, different terms.
  const sub = base.map((t) => (t.id === s.idOf.C ? { ...t, condition: [{ kind: "requires", id: s.idOf.E } as Node] } : t));
  assert.notEqual(settlementDigest(CONTRACT, s.group.id, sub), d0);
});

test("randomized: SDK encoder equals the independent encoder on 1,000 random coalitions", () => {
  let seed = 0x5eed4d;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const hex = () => Array.from({ length: 32 }, () => rnd(256).toString(16).padStart(2, "0")).join("");
  const ids = placeholderIdentities();
  const addrs = [...Object.values(ids), NATIVE_SAC_TESTNET, CONTRACT];
  for (let k = 0; k < 1000; k++) {
    const members: BoundTerms[] = [];
    const count = 1 + rnd(12);
    for (let m = 0; m < count; m++) {
      const nodes: Node[] = [];
      const len = 1 + rnd(8);
      for (let i = 0; i < len; i++) {
        const t = i === 0 ? rnd(3) : rnd(5);
        if (t === 0) nodes.push({ kind: "always" });
        else if (t === 1) nodes.push({ kind: "requires", id: hex() });
        else if (t === 2) nodes.push({ kind: "funding", recipient: addrs[rnd(addrs.length)], asset: addrs[rnd(addrs.length)], minAmount: BigInt(rnd(1 << 30)) * BigInt(1 + rnd(1 << 30)) * (rnd(4) === 0 ? 1n << 64n : 1n), measure: rnd(2) ? "gross" : "net" });
        else nodes.push({ kind: t === 3 ? "all" : "any", children: Array.from({ length: 1 + rnd(Math.min(i, 8)) }, () => rnd(i)) });
      }
      members.push({ id: hex(), condition: nodes });
    }
    const group = hex();
    assert.equal(settlementDigest(CONTRACT, group, members), referenceSettlementDigest(CONTRACT, group, members), `case ${k}`);
  }
});
