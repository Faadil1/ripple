// Content addresses shared with the Soroban contract (contract/src/lib.rs).
// Each preimage is the XDR of a Soroban tuple, i.e. an ScVal::Vec.
import { Address, xdr, nativeToScVal, hash } from "@stellar/stellar-sdk";
import type { Node } from "./mechanism";

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (a: string) => Address.fromString(a).toScVal();
const bytes = (hex: string) => {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`Expected 32-byte lowercase hex, got ${hex}`);
  return xdr.ScVal.scvBytes(hexToBytes(hex) as any);
};
const digest = (items: xdr.ScVal[]) => bytesToHex(new Uint8Array(hash(xdr.ScVal.scvVec(items).toXDR() as any)));

export function groupId(creator: string, nonce: bigint): string {
  return digest([sym("ripple_group_v1"), addr(creator), nativeToScVal(nonce, { type: "u64" })]);
}

export interface PaymentTerms {
  group: string;
  owner: string;
  beneficiary: string;
  asset: string;
  amount: bigint;
  expiresAt: bigint;
  nonce: bigint;
}

export function commitmentId(t: PaymentTerms): string {
  return digest([
    sym("ripple_commitment_v1"), bytes(t.group), addr(t.owner), addr(t.beneficiary), addr(t.asset),
    nativeToScVal(t.amount, { type: "i128" }), nativeToScVal(t.expiresAt, { type: "u64" }), nativeToScVal(t.nonce, { type: "u64" }),
  ]);
}

/** One coalition member's consent terms: its ID and its registered condition. */
export interface BoundTerms {
  id: string;
  condition: Node[];
}

/** Soroban `contracttype` encoding of a condition node (enum variant = [Symbol, value?]). */
export function nodeToScVal(n: Node): xdr.ScVal {
  switch (n.kind) {
    case "always": return xdr.ScVal.scvVec([sym("Always")]);
    case "requires": return xdr.ScVal.scvVec([sym("Requires"), bytes(n.id)]);
    case "funding": {
      // A contracttype struct is an ScMap keyed by field-name symbols in sorted order.
      const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
      const req = xdr.ScVal.scvMap([
        entry("asset", addr(n.asset)),
        entry("measure", xdr.ScVal.scvVec([sym(n.measure === "gross" ? "Gross" : "Net")])),
        entry("min_amount", nativeToScVal(n.minAmount, { type: "i128" })),
        entry("recipient", addr(n.recipient)),
      ]);
      return xdr.ScVal.scvVec([sym("Funding"), req]);
    }
    case "all":
    case "any":
      return xdr.ScVal.scvVec([sym(n.kind === "all" ? "All" : "Any"), xdr.ScVal.scvVec(n.children.map((c) => xdr.ScVal.scvU32(c)))]);
  }
}

/** Domain tag of the version 2 settlement digest (contract/src/lib.rs SETTLE_DOMAIN). */
export const SETTLE_DOMAIN = "ripple_settle_v2";

/**
 * The digest every owner authorises: sha256 of the XDR of
 * ("ripple_settle_v2", contract, group, [(id, condition), ...]) with members in canonical
 * (strictly ascending ID) order. Binds each registered condition to its commitment ID.
 */
export function settlementDigest(contract: string, group: string, members: BoundTerms[]): string {
  const pairs = members.map((m) => xdr.ScVal.scvVec([bytes(m.id), xdr.ScVal.scvVec(m.condition.map(nodeToScVal))]));
  return digest([sym(SETTLE_DOMAIN), addr(contract), bytes(group), xdr.ScVal.scvVec(pairs)]);
}
