// Generates fixtures/kat-consent.json: settlement-digest known-answer vectors computed
// with the independent reference encoder (src/core/independent-xdr.ts, no Stellar SDK).
// The Soroban contract (contract/src/consent.rs) and the SDK encoder (src/core/ids.ts)
// must both reproduce every digest.   Usage: node --import tsx tools/consent-kat.ts
import { writeFileSync } from "node:fs";
import { referenceLegacyV1Digest, referenceSettlementDigest } from "../src/core/independent-xdr";
import { commitmentId, groupId } from "../src/core/ids";
import type { Node } from "../src/core/mechanism";

const CONTRACT = "CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I";
const CREATOR = "GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG";
const OWNER = "GDPFRDZH36ELL66ATAUEVQKRHHO4JRUGJWPLUM3OXDGPWRPFASKEBNS3";
const BEN = "GDYDNZXUALEV4G2KHWKXWW7CCHI4GIRTQILK6BSQQ6Z7O245NJC5YDVI";
const ASSET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

const group = groupId(CREATOR, 42n);
const id = (nonce: bigint) => commitmentId({ group, owner: OWNER, beneficiary: BEN, asset: ASSET, amount: 4_000_000n, expiresAt: 1_800_000_000n, nonce });
const [lo, hi] = [id(1n), id(2n)].sort();

const rich: Node[] = [
  { kind: "requires", id: hi },
  { kind: "funding", recipient: BEN, asset: ASSET, minAmount: 1_000_000n, measure: "net" },
  { kind: "funding", recipient: OWNER, asset: ASSET, minAmount: 2_500_000n, measure: "gross" },
  { kind: "always" },
  { kind: "all", children: [1, 2] },
  { kind: "any", children: [0, 3, 4] },
];
const backRef: Node[] = [{ kind: "requires", id: lo }];
const backRefWrapped: Node[] = [{ kind: "requires", id: lo }, { kind: "always" }, { kind: "all", children: [0, 1] }];
const bigFunding: Node[] = [{ kind: "funding", recipient: BEN, asset: ASSET, minAmount: (1n << 70n) + 12345n, measure: "gross" }];

const vectors = [
  { name: "single-unconditional", members: [{ id: id(1n), condition: [{ kind: "always" }] as Node[] }] },
  { name: "all-node-types", members: [{ id: lo, condition: rich }, { id: hi, condition: backRef }] },
  { name: "same-ids-different-condition", members: [{ id: lo, condition: rich }, { id: hi, condition: backRefWrapped }] },
  { name: "swapped-bindings", members: [{ id: lo, condition: backRef }, { id: hi, condition: rich }] },
  { name: "i128-high-word", members: [{ id: lo, condition: bigFunding }] },
].map((v) => ({ ...v, contract: CONTRACT, group, digest: referenceSettlementDigest(CONTRACT, group, v.members) }));

const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
const doc = {
  description: "Settlement digest v2 known-answer vectors. Digests computed by src/core/independent-xdr.ts (no Stellar SDK). Regenerate with: node --import tsx tools/consent-kat.ts",
  vectors,
  legacyV1: { contract: CONTRACT, group, ids: [id(1n)], digest: referenceLegacyV1Digest(CONTRACT, group, [id(1n)]) },
};
writeFileSync(new URL("../fixtures/kat-consent.json", import.meta.url), json(doc) + "\n");
console.log(vectors.map((v) => `${v.name} ${v.digest}`).join("\n"));
console.log(`legacyV1 ${doc.legacyV1.digest}`);
