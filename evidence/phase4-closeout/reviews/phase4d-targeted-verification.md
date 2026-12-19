# Phase 4D evidence: consent integrity patch

Remediation of the Phase 4C independent review's P1 finding: coalition consent bound payment IDs but not the conditions registered under them. Recorded 2026-12-18 (UTC) on Stellar Testnet with fresh synthetic identities only. The Phase 4A (`CAAHSPF5…DQV3I`) and Phase 4C (`CBNTUFDA…KOJDS`) deployments and their evidence are unchanged.

Design: [docs/mechanism.md §3](../../docs/mechanism.md#3-settlement) · Threat model: [docs/consent-integrity.md](../../docs/consent-integrity.md) · Review response: [review/phase4c-response.md](../../review/phase4c-response.md).

Raw records: [deployment.json](deployment.json), [path-D.json](path-D.json), [path-EF.json](path-EF.json), [incompatible-ABCE.json](incompatible-ABCE.json), [forged-consent.json](forged-consent.json), [refund.json](refund.json), [cleanup-withdrawals.json](cleanup-withdrawals.json), [walkthrough/](walkthrough/).

## 1. Checks (Node 24.24.0, npm 11.21.3, Rust 1.100.1, Stellar CLI 30.1.0)

| Check | Command | Result |
|---|---|---|
| TypeScript tests (unit, oracle, Phase 4B oracle, equivalence, consent) | `npm test` | 41 / 41 pass (35 before + 6 consent) |
| Type check, production build | `npx tsc --noEmit`, `npm run build` | pass |
| Contract tests (unit, Phase 4B regression, equivalence, consent) | `cargo test --locked` | 42 / 42 pass (32 before + 10 consent) |
| Format, lint | `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` | clean |
| Dependencies | `npm audit` | 0 vulnerabilities |
| Clean-checkout Wasm, built twice from fresh clones of `d08818e` | `stellar contract build --manifest-path contract/Cargo.toml --locked --out-dir contract/out` | both `a37b827b28bdecd96714ae88f9d442080a6fba3ba124bfd3f2dbde3e0042a579` (19,778 bytes), identical to the deployed Wasm |

Differential and randomized results:

- **Known-answer vectors.** [`fixtures/kat-consent.json`](../../fixtures/kat-consent.json) holds 5 v2 vectors (unconditional; every node type; same IDs with a different condition; swapped bindings; an `i128` amount above 2^64) and the retired v1 vector. They were computed by `src/core/independent-xdr.ts`, an encoder written from the XDR definitions without the Stellar SDK. The contract (`known_answer_consent_digests_match_fixture`) and the SDK encoder in `src/core/ids.ts` reproduce all of them. The independent encoder also reproduces the Phase 4C v1 known answer `161145ad…b9f0`, which checks the encoder itself.
- **Randomized encoder comparison.** 1,000 random coalitions (1 to 12 members, up to 8 nodes each, every node type, amounts up to about 2^124): SDK encoder = independent encoder in every case.
- **Engine/contract equivalence.** The 400-case fixture now also carries the engine's consent digest for every coalition the engine accepts. For all 220, the contract's `settlement_digest(ids)` (from its stored conditions) equals the engine's digest. Registrations (2,304), settlements (3,362) and error codes still agree.
- **Phase 4B oracle (2,000 + 40 pools) and regression R-01…R-07:** unchanged and passing.

Resource use: maximum coalition of 12 in the host budget, 5,376,970 CPU instructions and 1,424,777 memory bytes (Phase 4C: 5,194,637 / 1,367,793). On testnet, path D used 6,645,299 declared instructions and was charged a fee of 38,286 stroops; path E + F used 8,191,361 and 45,635.

### Mandatory adversarial tests

| Requirement | Test(s) |
|---|---|
| Identical payment terms, different conditions → same ID, different digest | `identical_payment_terms_with_different_conditions_keep_the_id_but_change_the_digest` (Rust); `identical payment terms with a different condition …` (TS, using the real C variants) |
| Consent for one condition cannot authorise another | `consent_for_one_condition_cannot_authorise_an_alternative_condition`; testnet `attemptWrongCondition` |
| Changing any member's condition invalidates collected consent | `changing_any_members_condition_invalidates_collected_consent` (each of 4 positions), `every_member_condition_change_yields_a_distinct_digest`; TS equivalent over 5 members |
| Malicious forward-reference substitution | `forward_reference_substitution_cannot_reuse_consent` (added alternative, and a substituted reference whose target is then registered) |
| Reordering or mismatched condition-to-ID bindings | `swapped_or_reordered_condition_bindings_do_not_verify`; KAT `swapped-bindings` |
| Previous digest format cannot authorise | `consent_under_the_retired_v1_digest_is_refused`; testnet `attemptLegacyV1` |
| Cycles still executable | 4-member ring in every consent test settles with correct consent; `hidden_cooperation_path_*`, `two_cycle_*`; testnet paths D and E + F |
| AND/OR, gross/net, expiry, replay, refunds, rollback | Phase 4C tests unchanged and passing; plus `consent_is_replay_safe_after_settlement`; testnet refund |
| TS and Soroban identical digests from independent KAT | `known_answer_consent_digests_match_fixture`; `KAT: SDK and independent encoders …` |

## 2. Testnet deployment

| | |
|---|---|
| Contract | [`CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`](https://stellar.expert/explorer/testnet/contract/CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7) |
| Wasm SHA-256 | `a37b827b28bdecd96714ae88f9d442080a6fba3ba124bfd3f2dbde3e0042a579` (clean-checkout build of `d08818e`) |
| Wasm upload | [`d8df8523…85c1`](https://stellar.expert/explorer/testnet/tx/d8df8523c73f9678456cf79ca9dc252ef471006af91298147d6796d8348d85c1) |
| Deploy | [`258fbed4…448e`](https://stellar.expert/explorer/testnet/tx/258fbed4c0636547530d894f3e6bb8624c6414aca0421b8a6d72d1cba0eb448e) |
| Admin / upgrade | none |

Fresh synthetic identities (public keys) are in [deployment.json](deployment.json). One unit = 100,000 stroops = 0.01 XLM.

## 3. Results

For every successful settlement the service first checked that four values agree before any owner signed: the digest prepared from the displayed terms, the digest rebuilt from the conditions read back from the contract, the contract's own `settlement_digest(ids)`, and the digest in every authorisation entry the transaction requested (`digestCheck` in the JSON).

**Path D** (1 addition, 10 additional units, 110 executable). Settlement [`a6313063…4aaf`](https://stellar.expert/explorer/testnet/tx/a6313063ab073b8cda89b3752e7a42ff1cb5abb0b1e5af4184d4b2b44e834aaf), ledger 6,322,306, consent digest `926db925…6f46`, return value 11,000,000. Balances: carpenter +4,000,000, barge +4,500,000, mill +2,500,000, escrow −11,000,000. A, B, C, D all `Settled`. Events: 4 `transfer` and 1 `coalition_settled`.

**Path E + F** (2 additions, 9 additional units, 109 executable). Settlement [`dfc176c5…dec9`](https://stellar.expert/explorer/testnet/tx/dfc176c518195c7b0abbbf85f386317ce340a559f0d2cac2d12f24be4418dec9), ledger 6,322,314, digest `8651fb55…8627`, return value 10,900,000. Carpenter +4,000,000, barge +4,400,000, mill +2,500,000, escrow −10,900,000. All five `Settled`. Events: 5 `transfer` and 1 `coalition_settled`.

**Incompatible coalition {A, B, C, E}.** Simulation `Error(Contract, #13)`; submitted anyway with an explicit footprint: [`8f14c884…ef4f`](https://stellar.expert/explorer/testnet/tx/8f14c884b515c97e33dc3dfb0f5bbcd832c543a98cf07c1f0c23252ce71fef4f) `FAILED`, `Error(Contract, #13)`. Escrow 10,400,000 before and after; all four stay `Escrowed`, then each owner withdrew.

**Consent signed for different conditional terms** ([forged-consent.json](forged-consent.json)). A fresh group with A, B, C, D registered under the original conditions (C: `D OR (E AND F)`). Correct digest `0a6f89a3…c88f` (the contract's view agreed). All four owners then genuinely signed authorisation entries for a wrong digest, taken from a real simulation with only the digest argument replaced:

| Attempt | Digest signed | Transaction | Result |
|---|---|---|---|
| C's condition as `D OR E OR F` (same payment IDs, different terms) | `3ac6e902…a0a9` | [`ebdecf35…40cf`](https://stellar.expert/explorer/testnet/tx/ebdecf356bee3e0f9ec5c6f95d64ee2ffaacfabcef4511da85c6f5a2d39640cf) | `FAILED`, `Error(Auth, InvalidAction)` |
| Retired v1 digest (IDs only) | `b1534b31…ddf5` | [`8509ff8f…3b1f`](https://stellar.expert/explorer/testnet/tx/8509ff8fd1494478b6160fba3777dda0e3ba722507375de03ac1d4c01f543b1f) | `FAILED`, `Error(Auth, InvalidAction)` |

Every balance and state was identical before and after both attempts (A, B, C, D `Escrowed`). The same coalition then settled with consent on the correct digest: [`8cbaf6aa…03fd`](https://stellar.expert/explorer/testnet/tx/8cbaf6aa50aa925827aade3647a764c959b3f881a2f34a59dbb146f3b80903fd), 11,000,000 stroops, all four `Settled`.

**Expiry refund.** A one-unit commitment with a 60 s expiry; early refund without the owner refused; after expiry a permissionless refund [`24b39326…468b`](https://stellar.expert/explorer/testnet/tx/24b39326275682735cdb3a7baff8e251f6b2173a264a3a984f5d343305d0468b) returned 1,000,000 stroops to the owner; state `Refunded`.

**Failed experiment, disclosed.** The first full qualification run stopped in the forged-consent step after registering A, B, C, D, because the tool decoded the simulation's credentials with the wrong field. The tool was fixed and that step re-run (results above). The four commitments left escrowed by the stopped run were withdrawn by their owners ([cleanup-withdrawals.json](cleanup-withdrawals.json)). No commitment on the contract is left `Escrowed`.

## 4. Browser walkthrough

`npm run judge` with the Phase 4D service, driven by headless Chrome (`tools/browser-walkthrough.ts --execute`); report [walkthrough/report-testnet.json](walkthrough/report-testnet.json), screenshots in [walkthrough/](walkthrough/).

- Discovery steps unchanged: paths D and E + F; removing D leaves E + F; `D AND E AND F` gives D + E + F; amending D to 11 leaves E + F; no overflow at 390 px.
- **Prepare** now shows the consent digest and its version (`ripple_settle_v2`) and, for every member, the complete condition node by node with full commitment IDs ([6-prepared.jpg](walkthrough/6-prepared.jpg)).
- **Execute** settled path E + F in [`4de733af…1eab`](https://stellar.expert/explorer/testnet/tx/4de733af4a81bfed311a0f74ba52c1035f1a6a1219b03365e273054091ba1eab) (ledger 6,322,390). The evidence view states that all four digest sources matched before signing. An earlier walkthrough run, before a wording and list-style fix to that screen, also settled E + F in [`bdcc549b…e987`](https://stellar.expert/explorer/testnet/tx/bdcc549bb72fb254ba7aff9df493079041abb2a9eb64945da4ff99feab82e987).

## 5. Limitations

- The independent Phase 4C review document was not available in this project. The response covers the P1 finding as described in the Phase 4D mandate; see [review/phase4c-response.md](../../review/phase4c-response.md).
- Consent binds the exact registered encoding of each condition, not its meaning (fail closed).
- Signing keys are synthetic and held by the loopback service. A wallet deployment would need the wallet to show the decoded terms behind the digest.
- No multi-asset support, DEX integration, public remote execution or interface redesign, as required.
