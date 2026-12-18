// Independent reference encoder for the settlement digest, written directly from the
// Stellar XDR definitions (Stellar-contract.x) without the Stellar SDK. It exists only
// to cross-check the SDK-based encoder in ids.ts and the Soroban contract against
// known-answer vectors (fixtures/kat-consent.json). Not used at runtime.
import { createHash } from "node:crypto";
import type { Node } from "./mechanism";

// ScValType discriminants.
const SCV_U32 = 3, SCV_I128 = 10, SCV_BYTES = 13, SCV_SYMBOL = 15, SCV_VEC = 16, SCV_MAP = 17, SCV_ADDRESS = 18;
// ScAddressType discriminants.
const SC_ADDRESS_ACCOUNT = 0, SC_ADDRESS_CONTRACT = 1;

class W {
  private parts: number[] = [];
  u32(v: number) { this.parts.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return this; }
  i64(v: bigint) { const u = BigInt.asUintN(64, v); for (let s = 56n; s >= 0n; s -= 8n) this.parts.push(Number((u >> s) & 255n)); return this; }
  u64(v: bigint) { return this.i64(BigInt.asIntN(64, v)); }
  raw(b: Uint8Array) { for (const x of b) this.parts.push(x); return this; }
  /** var-length opaque / string: length, bytes, zero padding to 4. */
  opaque(b: Uint8Array) { this.u32(b.length).raw(b); while (this.parts.length % 4) this.parts.push(0); return this; }
  bytes() { return Uint8Array.from(this.parts); }
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Decode a strkey (G... account or C... contract) to its 32-byte payload, checking version and CRC16-XModem. */
export function strkeyPayload(s: string): { kind: "account" | "contract"; key: Uint8Array } {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error(`invalid strkey character in ${s}`);
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  if (out.length !== 35) throw new Error(`unexpected strkey length for ${s}`);
  let crc = 0;
  for (const b of out.slice(0, 33)) {
    crc ^= b << 8;
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  if ((out[33] | (out[34] << 8)) !== crc) throw new Error(`bad strkey checksum for ${s}`);
  const version = out[0];
  const kind = version === 6 << 3 ? "account" : version === 2 << 3 ? "contract" : null;
  if (!kind) throw new Error(`unsupported strkey version for ${s}`);
  return { kind, key: Uint8Array.from(out.slice(1, 33)) };
}

const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const ascii = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

function symbol(w: W, s: string) { w.u32(SCV_SYMBOL).opaque(ascii(s)); }
function bytes32(w: W, h: string) { w.u32(SCV_BYTES).opaque(hex(h)); }
function address(w: W, a: string) {
  const { kind, key } = strkeyPayload(a);
  w.u32(SCV_ADDRESS);
  // ScAddress: account -> PublicKey (PUBLIC_KEY_TYPE_ED25519 = 0, 32 bytes); contract -> 32-byte hash.
  if (kind === "account") w.u32(SC_ADDRESS_ACCOUNT).u32(0).raw(key);
  else w.u32(SC_ADDRESS_CONTRACT).raw(key);
}
/** ScVec / ScMap are optional pointers: present flag 1, then the count. */
function vecHeader(w: W, n: number) { w.u32(SCV_VEC).u32(1).u32(n); }

function node(w: W, n: Node) {
  switch (n.kind) {
    case "always": vecHeader(w, 1); symbol(w, "Always"); return;
    case "requires": vecHeader(w, 2); symbol(w, "Requires"); bytes32(w, n.id); return;
    case "funding":
      vecHeader(w, 2); symbol(w, "Funding");
      w.u32(SCV_MAP).u32(1).u32(4);
      symbol(w, "asset"); address(w, n.asset);
      symbol(w, "measure"); vecHeader(w, 1); symbol(w, n.measure === "gross" ? "Gross" : "Net");
      symbol(w, "min_amount"); w.u32(SCV_I128).i64(n.minAmount >> 64n).u64(n.minAmount & ((1n << 64n) - 1n));
      symbol(w, "recipient"); address(w, n.recipient);
      return;
    case "all":
    case "any":
      vecHeader(w, 2); symbol(w, n.kind === "all" ? "All" : "Any");
      vecHeader(w, n.children.length);
      for (const c of n.children) w.u32(SCV_U32).u32(c);
      return;
  }
}

/** sha256(XDR(ScVal::Vec["ripple_settle_v2", contract, group, [[id, [node...]]...]])). */
export function referenceSettlementDigest(contract: string, group: string, members: { id: string; condition: Node[] }[]): string {
  const w = new W();
  vecHeader(w, 4);
  symbol(w, "ripple_settle_v2");
  address(w, contract);
  bytes32(w, group);
  vecHeader(w, members.length);
  for (const m of members) {
    vecHeader(w, 2);
    bytes32(w, m.id);
    vecHeader(w, m.condition.length);
    for (const n of m.condition) node(w, n);
  }
  return createHash("sha256").update(w.bytes()).digest("hex");
}

/** The retired version 1 digest: sha256(XDR(["ripple_settle_v1", contract, group, [id...]])). */
export function referenceLegacyV1Digest(contract: string, group: string, ids: string[]): string {
  const w = new W();
  vecHeader(w, 4);
  symbol(w, "ripple_settle_v1");
  address(w, contract);
  bytes32(w, group);
  vecHeader(w, ids.length);
  for (const id of ids) bytes32(w, id);
  return createHash("sha256").update(w.bytes()).digest("hex");
}
