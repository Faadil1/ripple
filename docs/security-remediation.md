# Phase 4B findings: remediation matrix

Findings from [the Phase 4B review](../review/phase4b/Ripple-Phase-4B-independent-review.md) of `7ebf5ce`. "Test" names the test that now enforces the fix.

## Security

| ID | Finding | Remediation | Test | Status |
|---|---|---|---|---|
| S-1 | Sham funding: self-routed money in an open group satisfied a victim's funding threshold. | Authenticated, immutable groups with participant and recipient lists. Funding is recipient-specific (named recipient and asset) and counts only transfers to that recipient in the same settlement; gross and net are distinct, explicit measures. Self-payments are rejected at registration. Interdependence is expressed with `Requires(id)` instead of totals. | `r01_sham_funding_is_rejected` (R-01 inverted), `unrelated_payouts_never_count_toward_recipient_specific_funding`, `gross_and_net_funding_are_distinct`, TS `funding: only transfers to the named recipient count` | Fixed |
| S-2 | Forged roles: self-declared role bits unlocked role conditions. | Roles removed from the executable condition language. Dependencies on a specific party are `Requires(id)` references to that party's owner-bound, content-addressed commitment. Synthetic labels stay labels; on-chain signatures do not attest real-world qualifications (stated in UI and docs). | `r02_forged_role_claim_cannot_satisfy_a_reference` (R-02 inverted), `content_addressed_ids_prevent_squatting_and_substitution` | Fixed |
| S-3 | Any caller chose which feasible subset settled. | Every distinct owner must authorise the exact canonical coalition digest (`require_auth_for_args`). Since Phase 4D the digest (`ripple_settle_v2`) also binds every member's registered condition to its ID; see [consent-integrity.md](consent-integrity.md). Signatures for one coalition do not authorise another, so participants choose between alternatives. Owners can withdraw before expiry. | `r03_third_party_cannot_choose_the_coalition` (R-03 inverted), `settlement_requires_every_owner_to_authorise_the_exact_coalition`, `settle_records_one_authorisation_per_distinct_owner_bound_to_digest` | Fixed |
| S-4 | Hosted signer exposure: unauthenticated `/api/execute`, no limits, shared sequence. | Service binds to 127.0.0.1 only; Host and Origin checks (DNS rebinding); strict schema validation; execution accepts only a server-prepared canonical coalition (runs expire after 10 min); one execution in flight; per-client hourly and daily budgets; Phase 4C keys are fresh and isolated. Public hosting is designed but not enabled (see [remote-execution.md](remote-execution.md)). | Manual checks in `evidence/phase4c/README.md` | Mitigated (loopback only) |
| S-5 | Predictable caller-chosen IDs could be squatted. | IDs are derived from owner-bound terms; group IDs from (creator, nonce). | `r05_commitment_ids_cannot_be_squatted` | Fixed |
| S-6 | `startsWith` static path check. | `path.relative` containment check. | Manual check (`/..%2f` returns 400) | Fixed |
| S-7 | TTL requested above network max; instance TTL never extended. | Extend to `max_ttl()` (threshold half), also the instance TTL, on every write. | `r06_register_under_mainnet_like_max_ttl`, `r07_entry_ttls_outlive_the_maximum_expiry` | Fixed |

## Algorithmic

| ID | Finding | Remediation | Test | Status |
|---|---|---|---|---|
| A-1 | Conditions saw only totals and roles: conditional crowdfunding. | Bounded positive language: `Always`, `Requires(id)`, recipient-specific `Funding`, `All`, `Any`; cycles; heterogeneous conditions across distinct beneficiaries. | `hidden_cooperation_*`, `two_cycle_*`, `and_or_semantics_*`, O-9 | Fixed |
| A-2 | Engine proposed coalitions larger than the contract accepts. | One shared limit (12); discovery never enumerates beyond it. | O-2, O-3, R-04, `maximum supported coalition` | Fixed |
| A-3 | Executed coalition was a hard-coded mapping. | Server re-runs discovery with the real testnet identities, returns exact IDs and terms, and executes only that canonical coalition after re-validating it against on-chain state. Path A/B mappings removed. | `tools/testnet.ts` `prepare`/`execute`; testnet evidence | Fixed |
| A-4 | `maxAdditional = 8` hid cheaper paths. | Exhaustive over all subsets up to the contract limit; explicit `bound_exceeded` instead of truncation. | O-4, `discovery refuses pools beyond its declared bound` | Fixed |
| A-5 | Repo oracle could not see status, group, asset, expiry or duplicate bugs. | New independent oracle over all lifecycle states, two groups, two assets, expiry; plus a 400-case engine/contract equivalence fixture covering every error path. | `src/core/oracle.test.ts`, `contract/src/equivalence.rs` | Fixed |
| A-6 | Malformed runtime input passed or threw. | Total validation, never throws; malformed candidates skipped by discovery. | O-6, O-7, `malformed and excessive conditions` | Fixed |
| A-7 | Feasibility is not monotone. | Documented; discovery never prunes on infeasibility (only supersets of feasible sets are skipped, which cannot be minimal). | O-5 | Documented |
| A-8 | Locale-dependent ordering. | Byte-order ID comparison everywhere. | O-11 | Fixed |
| Objective | Lowest added cost minimises the beneficiary's receipts; no owner of the objective. | Ordering is labelled as not a recommendation; costs attributed to the joiners; receipts per recipient shown; participants choose by signing. | O-12 | Fixed |

## Evidence and reproducibility

| Finding | Remediation | Status |
|---|---|---|
| Stroops/XLM errors in `evidence/testnet-settlements.md` | Corrected (1.09 XLM, 1.1 XLM, 900,000 stroops = 0.09 XLM), marked as corrections. | Fixed |
| Missing `wasm32v1-none` target | Added to `rust-toolchain.toml`. Clean-checkout build recorded in `evidence/phase4c/README.md`. | Fixed |
| `npm run judge` crashed without `.local-state` | Serves the local simulation with a one-line instruction. | Fixed |
| Badge said "TESTNET EXPERIENCE" in simulation | Badge reflects the real mode. | Fixed |
| No live failed settlement | Qualification submits an incompatible coalition with an explicit footprint and records the result; simulation evidence recorded separately. | See `evidence/phase4c/` |

## Phase 4C review (Phase 4D)

| ID | Finding | Remediation | Test | Status |
|---|---|---|---|---|
| P1 | Consent bound payment IDs but not the conditions registered under them. | Versioned digest `ripple_settle_v2` over (contract, group, canonical [(id, registered condition)]), computed by the contract from storage; v1 retired; service verifies the digest from registered conditions before signing and shows full terms. | `contract/src/consent.rs`, `src/core/consent.test.ts`, testnet `evidence/phase4d/forged-consent.json` | Fixed |
