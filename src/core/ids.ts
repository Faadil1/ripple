// Content addresses shared with the Soroban contract (contract/src/lib.rs).
// Each preimage is the XDR of a Soroban tuple, i.e. an ScVal::Vec.
import { Address, xdr, nativeToScVal, hash } from "@stellar/stellar-sdk";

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

export function settlementDigest(contract: string, group: string, canonicalIds: string[]): string {
  return digest([sym("ripple_settle_v1"), addr(contract), bytes(group), xdr.ScVal.scvVec(canonicalIds.map(bytes))]);
}
