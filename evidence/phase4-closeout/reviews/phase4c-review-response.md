# Response to the Phase 4C independent review (Phase 4D)

Reviewed baseline: `0deda01ebd483aefd408a5d79b0de90aed6e51f3`. Remediation is on the same branch (`phase4c/core-mechanism-revision`, PR #1) in isolated commits on top of the baseline; history is not rewritten.

The review document itself was not available to this implementation session. This response is based on the findings as stated in the Phase 4D mandate. If the review contains further findings, they are not addressed here.

## Reproduced by the review (no change needed)

All 35 TypeScript tests, all 32 Soroban tests, the production build, the deployed Wasm hash and the reported testnet transactions. These are still valid as Phase 4C history. The Phase 4C deployment `CBNTUFDA…KOJDS` is not modified.

## P1: coalition consent bound payment IDs but not the registered conditions

**Finding.** The settlement digest was `sha256(XDR(("ripple_settle_v1", contract, group, ids)))`. Commitment IDs cover payment terms but intentionally not conditions (so cycles can be expressed), so the same ID could be registered with a condition the other owners never saw, and their signatures would still authorise settlement.

**Status: Fixed.** Candidate commit: see the PR description.

| Requirement | Implementation |
|---|---|
| Stable payment IDs, cycles preserved | `commitment_id` unchanged (payment terms only); conditions are not hashed into IDs. Cyclic scenarios still settle in tests and on testnet. |
| Canonical, deterministic condition encoding | The exact registered `Vec<Node>` as Soroban XDR; immutable after validation; specified in `docs/mechanism.md` (Consent encoding). |
| Versioned digest binding contract, group, canonical IDs and every member's condition | `ripple_settle_v2`: `sha256(XDR(("ripple_settle_v2", contract, group, [(id, condition)...])))` in canonical ID order. |
| Each condition bound to its commitment ID | `(id, condition)` pairs inside the preimage. |
| Digest computed independently in the contract | `settle` builds the pairs from storage; the caller never supplies a digest. `settlement_digest(ids)` exposes the same computation; `consent_digest(group, members)` is a pure helper. |
| Every distinct owner authorises the new digest | `require_auth_for_args([digest])` once per distinct owner, unchanged in structure. |
| TS/Rust encoding equivalence | `src/core/ids.ts` `settlementDigest`; KAT vectors from an SDK-independent encoder; 1,000 randomized SDK-vs-reference cases; 220 engine-vs-contract digests in the equivalence fixture. |
| Previous digest format cannot authorise | New domain tag; v1 code removed; unit test and a FAILED testnet transaction signed with the v1 digest. |
| Preparation shows the complete conditional terms | Prepare screen lists every member's condition node by node with full IDs, plus the digest and its version. |
| Service rebuilds the digest from registered conditions and rejects discrepancies before signing | `execute` reads every condition back, rebuilds the digest, compares with the prepared digest, the contract's `settlement_digest(ids)` and every requested authorisation entry; refuses on any difference. |
| Mandatory adversarial tests | `contract/src/consent.rs` (10 tests), `src/core/consent.test.ts` (6 tests); mapping in `evidence/phase4d/README.md`. |
| New testnet deployment from a clean checkout | `CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`, Wasm `a37b827b…a579` (reproduced twice). |
| Node 24 | All checks run on Node 24.24.0. |

Threat model: `docs/consent-integrity.md`. Evidence: `evidence/phase4d/README.md`.

## Out of scope (unchanged, as required)

Multi-asset support, DEX integration, public remote execution, interface redesign.
