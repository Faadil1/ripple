# Consent integrity threat model (Phase 4D)

## What consent must mean

When an owner signs a settlement, they agree to one exact outcome: **these payments** (owner, beneficiary, asset, amount, expiry, nonce for every member) settle together **under these conditions** (every member's registered condition) in **this group** on **this contract**. Nothing the owner did not see may be swapped in afterwards, and no signature may be replayed for a different outcome.

Phase 4C bound the payments (through content-addressed IDs) but not the conditions. Because a commitment ID deliberately excludes its condition (so that cyclic references are possible), the same ID can be registered with any condition. A signature on an IDs-only digest therefore did not say which conditions the owner had agreed to. The Phase 4C independent review classified this as P1.

## Assets and actors

- **Assets.** Escrowed funds; each owner's consent (a Soroban authorisation entry over `settle(digest)`).
- **Owners** sign consent for their own commitments. An owner may be malicious towards the others.
- **Coordinator / executor** (the loopback service in this repository, or any third party) prepares coalitions, collects signatures and submits the transaction. Untrusted.
- **Discovery engine** proposes coalitions. Untrusted.
- **Contract** is the only authority.

## Threats and mitigations

| # | Threat | Mitigation | Evidence |
|---|---|---|---|
| T-1 | **Condition substitution.** Owners sign while a member is hypothetical; its owner then registers the same payment (same ID) with a different condition. | The digest includes every member's registered condition; the contract recomputes it from storage, so the signatures no longer match. | `consent_for_one_condition_cannot_authorise_an_alternative_condition`; testnet `attemptWrongCondition` (FAILED, `Error(Auth, InvalidAction)`) |
| T-2 | **Stale consent.** Any member's condition differs from the terms that were signed, even with the same meaning. | Exact encoding, no normalisation; each of the four positions tested. | `changing_any_members_condition_invalidates_collected_consent`, `every_member_condition_change_yields_a_distinct_digest` |
| T-3 | **Forward-reference substitution.** A condition that referenced a not-yet-registered commitment is registered referencing a different one (or an extra alternative). | References are part of the condition and therefore of the digest. | `forward_reference_substitution_cannot_reuse_consent` (both variants), TS `forward-reference substitution …` |
| T-4 | **Binding swap / reordering.** Conditions are moved between members, or the pairs are listed in another order. | Each condition is paired with its ID; the contract always uses canonical ID order; non-canonical ID lists are rejected. | `swapped_or_reordered_condition_bindings_do_not_verify`, KAT `swapped-bindings` |
| T-5 | **Downgrade.** Consent collected under the v1 (IDs-only) format is replayed. | New domain tag `ripple_settle_v2`; no v1 code path exists. | `consent_under_the_retired_v1_digest_is_refused`; testnet `attemptLegacyV1` (FAILED) |
| T-6 | **Coalition cherry-picking or extension.** | IDs remain in the digest; a subset or superset has a different digest. | Phase 4C tests `settlement_requires_every_owner_…`, R-03 |
| T-7 | **Cross-contract / cross-group replay.** | Contract address and group ID are in the preimage. | TS `… a different contract or group never shares consent` |
| T-8 | **Replay after settlement.** | Settled members are terminal (`WrongStatus`); Soroban auth nonces are single-use. | `consent_is_replay_safe_after_settlement` |
| T-9 | **Executor shows one thing and asks for another.** The service could display terms A and request signatures for terms B. | Before any owner signs, the service (1) reads every registered condition back from the contract, (2) rebuilds the digest from those conditions, (3) asks the contract for `settlement_digest(ids)`, (4) checks that every authorisation entry in the simulated transaction requests that same digest, and refuses on any difference. The prepare screen shows every member's complete condition node by node, with full IDs. | `tools/testnet.ts` `execute`, `invoke(…, expectDigest)`; `digestCheck` in `evidence/phase4d/path-*.json` |
| T-10 | **Encoder divergence** between TypeScript (what signers are shown) and Rust (what the contract checks). | Known-answer vectors from an SDK-independent encoder, reproduced by both; 1,000 randomized SDK-vs-reference comparisons; 220 engine-vs-contract digests in the equivalence fixture. | `fixtures/kat-consent.json`, `src/core/consent.test.ts`, `contract/src/consent.rs`, `contract/src/equivalence.rs` |

## Residual risks and limits

- **Meaning is not normalised.** Two conditions that mean the same thing but are structured differently produce different digests. This is deliberate (fail closed) but means owners must sign the exact registered structure.
- **Signers must see the terms.** The digest only protects an owner who checks what it covers. In this repository all signing keys are synthetic and held by the loopback service, which performs the checks in T-9. A wallet-based deployment would need the wallet or a trusted viewer to display the decoded terms.
- **Refund and registration** are not coalition consent and are unchanged: registration needs the owner's authorisation of the exact terms passed to `register`; early withdrawal needs the owner; refund after expiry is permissionless and always pays the owner.
- **Pre-signed entries expire.** Soroban signature expiration ledgers bound how long collected consent stays usable.
