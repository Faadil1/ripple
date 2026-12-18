# Ripple Phase 4B independent review

Dec 18, 2026 · @Faadil

Reviewed commit `7ebf5ced7a1f4129570b8c27991e6527af7c699d` (main, reported baseline 7ebf5ce). Recommended verdict: **RETURN\_FOR\_CORE\_MECHANISM\_REVISION**, scoped as a focused contract change rather than a restart.

## Verdict

**RETURN\_FOR\_CORE\_MECHANISM\_REVISION.** The engineering is clean and the reported testnet settlements are real, but the contract does not enforce the guarantee the product sells. A participant’s condition (“release my money only if the coalition reaches 100” or “only if a medic joins”) can be satisfied by an outsider at almost no cost. Separately, every shipped scenario reduces to conditional crowdfunding with a role checklist. Both problems sit in the core mechanism, so a product-experience phase built on top would polish a guarantee that does not hold. The revision is small (a few days of contract work, listed under Prioritized improvements), not a restart.

The five findings that drive the verdict:

1. **CRITICAL, demonstrated.** Funding thresholds count money that is routed back to the person who supplied it. A victim’s 60 settles to the project while the project receives 60, not the 100 the victim required (test R-01).
2. **HIGH, demonstrated.** Role masks are self-declared. Anyone can claim “medic + driver” with a 1-stroop commitment to themselves and unlock a roles-conditioned donation (test R-02).
3. **HIGH, design.** The predicates are only “coalition total ≥ X” and “these role labels are present”. No commitment can depend on a specific other participant, commitment or payout. In all three shipped scenarios every member carries the identical condition, which is exactly an all-or-nothing pledge drive.
4. **MEDIUM, demonstrated.** The TypeScript engine proposes coalitions the contract rejects (more than 12 members), and the testnet execution path does not use the discovery output at all: Path A and Path B are hard-coded participant lists in `tools/testnet.ts`.
5. **MEDIUM, demonstrated.** A remote judge cannot reproduce the on-chain experience. `npm run judge` crashes without the builder’s ignored `.local-state/`, and the only alternative is a full Rust, Stellar CLI and Friendbot setup. Without it the UI is a static simulation that still shows a green “TESTNET EXPERIENCE” badge.

What holds up: the discovery engine matched an independent oracle on 400 randomized scenarios, the contract’s escrow conservation, atomic rollback, replay and expiry logic are sound, all three reported transactions succeeded on testnet with the claimed amounts, and the deployed code hash matches the documented build.

## Independent reproduction

All of the builder’s own checks reproduce on a fresh clone in a separate cloud container. Nothing was pushed, merged or deployed, and no testnet state was changed.

| Check | Environment | Result |
| --- | --- | --- |
| `npm ci` + `npm run check` (6 TS tests, 250 seeded cases, Vite build) | Node 22.23.5 (repo asks for ≥24), npm 10.9.9 | PASS 6/6, build OK |
| `cargo test --locked` (7 contract tests) | Rust 1.100.1, soroban-sdk 30.0.0 | PASS 7/7 |
| Review oracle suite, 12 tests (O-1 to O-12) | Same, run against repo `src/mechanism.ts` | 12 PASS; each one asserts a finding below |
| Review adversarial contract suite, 7 tests (R-01 to R-07) | Copy of `contract/` with an extra test module | 7 PASS; R-01 and R-02 show the funds-release defects |
| `npm run judge` with no `.local-state/` | Same | Crashes with `ENOENT .local-state/testnet.json` |
| Headless Chrome walkthrough of `vite` dev build | Chrome, 1440 px and 390 px | Works as a local simulation |
| `stellar contract build` byte-for-byte Wasm rebuild | Stellar CLI 30.1.0 from source | PASS: SHA-256 matches deployed code 0797e91a…5f0e (after adding the wasm32v1-none target) |

The review test files are kept outside the repository so the official branch stays untouched. They can be added to the repo as regression tests once fixes are authorized.

## Security findings

“Demonstrated” means a passing review test or a reproduced run shows the behaviour. “Hypothetical” means it follows from the code but was not exercised. Line numbers are at commit 7ebf5ce.

| ID | Severity | Type | Finding | Source | Evidence |
| --- | --- | --- | --- | --- | --- |
| S-1 | CRITICAL | Demonstrated | **Sham funding.** `settle` sums every member’s amount toward each `Funding` threshold, but each member pays its own `beneficiary`, and group IDs are an open namespace. An attacker registers 40 to themselves with `Funding(1)` in the victim’s public group and settles. Victim’s `Funding(100)` passes; the project gets 60; the attacker gets their 40 back. The assurance guarantee is void. | `contract/src/lib.rs:163-249` (sum at 206-209, payout at 236-241) | R-01 |
| S-2 | HIGH | Demonstrated | **Forged roles.** `roles: u32` is whatever the registering owner passes. Nobody attests it. A 1-stroop self-paying commitment with `roles = MEDIC\|DRIVER` releases a `Roles(MEDIC\|DRIVER)` donation. | `lib.rs:104-116, 210, 219` | R-02 |
| S-3 | MEDIUM | Demonstrated | **Caller chooses the coalition.** `settle` is permissionless and takes any feasible subset. A third party can settle a minimal subset, excluding willing pledgers and stranding leftovers until expiry, or front-run an intended coalition. | `lib.rs:163` | R-03 |
| S-4 | MEDIUM | Hypothetical | **Hosted signer exposure.** The judge server holds every synthetic participant’s secret key, `/api/execute` has no authentication, rate limit, per-visitor budget or concurrency control, and all transactions share one executor sequence number. Exposed publicly, it can be drained (about 1.1 XLM per call per path plus fees) or wedged by parallel calls. Only the `Origin` header is checked. | `tools/testnet.ts:370-397, 424` | Code reading |
| S-5 | LOW | Demonstrated | **Predictable IDs, squattable.** Demo IDs are `sha256("ripple/estuary/<nonce>/commitment/<i>")` with a sequential nonce. Anyone can pre-register them, so the judge’s next run fails with `DuplicateId`. | `tools/testnet.ts:288, 302`; `lib.rs:130-133` | R-05 |
| S-6 | LOW | Hypothetical | **Static path check.** `requested.startsWith(root)` would also accept a sibling directory such as `dist2/`. No such directory exists today, and `.local-state/` is not reachable. | `tools/testnet.ts:406` | Code reading |
| S-7 | INFO | Verified | **TTL.** `extend_ttl(key, 100_000, 6_000_000)` asks for more than the network maximum; for persistent entries the host clamps it, so it does not fail. The contract instance and code TTL are never extended. Under Protocol 23, archived entries are restored automatically when simulation adds them to the restore list. | `lib.rs:151` | R-06, R-07; [state archival docs](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/state-archival) |

These hold up under review and need no change: owner auth precedes escrow (`lib.rs:116`); payouts go only to stored addresses; duplicate IDs and replay are rejected; expiry and refund boundaries are consistent (settle needs `expires_at > now`, refund needs `now ≥ expires_at`); a failed later transfer rolls back earlier ones; checked `i128` addition; no admin or upgrade path. Escrow conservation holds per commitment. S-1 does not break conservation. It breaks the meaning of the conditions.

## Algorithmic findings

The search code is correct within its bounds: `findUnlockPaths` matched an independent oracle on 400 randomized scenarios (115 with at least one unlock path). The oracle was written from the contract’s rules, not the TypeScript, and the scenarios mixed groups, expired entries and settled, refunded and escrowed statuses. The weaknesses are in the parity with the contract, the test oracle and what the predicates can express.

| ID | Severity | Type | Finding | Source | Evidence |
| --- | --- | --- | --- | --- | --- |
| A-1 | HIGH | Design | **Weak interdependence.** Conditions see only the coalition total and the set of role labels. A commitment cannot reference another commitment, participant, beneficiary or outcome. With uniform conditions (every shipped scenario), feasibility is exactly “total ≥ T and roles present”, which is conditional crowdfunding. | `src/mechanism.ts:1-4`, `src/scenarios.ts` | O-9 |
| A-2 | MEDIUM | Demonstrated | **Engine and contract disagree on size.** `discoverFeasibleCoalitions` returns coalitions of up to 16 members and `findUnlockPaths` up to targets + 8; the contract rejects more than 12 with `TooManyCommitments`. | `mechanism.ts:100, 141`; `lib.rs:8, 164` | O-2, O-3, R-04 |
| A-3 | MEDIUM | Demonstrated | **Discovery is not what executes.** The UI computes paths, but `/api/execute` maps index 0 and 1 to fixed participant lists. The UI re-sorts Estuary paths so the indices line up. Change the scenario data and the testnet run silently settles something else. | `tools/testnet.ts:294-301`; `src/main.ts:35` | Code reading |
| A-4 | LOW | Demonstrated | **“Lowest cost” can be wrong.** `maxAdditional = 8` silently drops larger subsets. With nine 1-unit options and one 50-unit option, the engine offers only the 50-unit path; the true minimum is 9. README says it “considers up to 16 compatible additions”, which overstates completeness. | `mechanism.ts:100, 113` | O-4 |
| A-5 | LOW | Demonstrated | **The repo’s oracle cannot catch status, group, asset, expiry or duplicate bugs.** `tinyCase` always uses one group, one asset, unexpired entries and `available` status. The repo oracle also rejects `escrowed`, which the engine accepts, so the two specs already disagree where no test looks. | `src/mechanism.test.ts:5-46` | O-8 |
| A-6 | LOW | Demonstrated | **Malformed runtime input.** A `funding` condition without `minAmount` passes `validateCommitment` and counts as satisfied. A `roles` condition without `requiredRoles` throws instead of being rejected. | `mechanism.ts:49, 86-91` | O-6, O-7 |
| A-7 | INFO | Demonstrated | **Feasibility is not monotone.** Adding a member with a higher threshold can break a feasible set (the docs call the conditions monotone, which is true per predicate, not per coalition). The search handles this correctly because it never prunes on infeasibility. | `docs/architecture.md` | O-5 |
| A-8 | INFO | Demonstrated | **Locale-dependent ordering.** Ties and display order use `localeCompare`, which depends on the runtime locale. It does not affect feasibility. | `mechanism.ts:70, 107, 137, 150` | O-11 |

**Minimality and optimality.** Results are inclusion-minimal. Because amounts are positive, the first result sorted by added amount is also the globally cheapest within the bound. Outside the 8-addition bound (A-4) that no longer holds.

**Integer precision.** Each amount must be a safe integer but the sum is not checked. Rounding starts only above 2^53, where every valid threshold is already met, so no feasibility decision can flip. Only displayed totals could be off. On chain, amounts are `i128` with checked addition.

**Complexity.** Worst case `findUnlockPaths` (16 candidates, never feasible, about 39k subsets) took 106 ms; `discoverFeasibleCoalitions` on 16 always-feasible commitments took 575 ms and returned 65,535 coalitions. That is fine for the demo, but exponential: it cannot scale to an open market without a different formulation, such as an integer program or a constraint solver.

**Does the objective serve the beneficiary?** Ranking by “lowest added cost” minimises the money the dock cooperative receives (Path B pays it 109, Path A 110). Ordinary crowdfunding would take every pledge. The objective needs a stated owner: whose cost is being minimised, and why that party controls settlement.

## Testnet evidence

All three reported transactions exist, succeeded and moved the claimed amounts through contract `CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I`. The deployed code hash matches the documented build. The evidence file misstates the XLM figures by a factor of ten. This container’s network blocks Stellar RPC and Horizon directly, so the records were read from public Horizon JSON through web-fetch tools and the XDR was decoded locally with the repo’s `@stellar/stellar-sdk`.

| Claim | Status | What was checked |
| --- | --- | --- |
| Path A settle `e438e1b7…d9e3` succeeded | **Verified** | Ledger 6,311,531, 2026-12-18 08:08:30 UTC. Calls `settle` on the reported contract with 3 IDs that match the evidence file. SAC transfers of 0.6, 0.4 and 0.1 XLM, all to beneficiary `GCX2ZE7G…N4QNP`. |
| Path B settle `3ff5ad5a…ed2b` succeeded | **Verified** | Ledger 6,311,504, 08:06:15 UTC. 4 IDs. Transfers of 0.6, 0.4, 0.04 and 0.05 XLM to the same beneficiary. |
| Refund `7bdf9a3e…0eaf` succeeded | **Verified** | Ledger 6,311,590, 08:13:25 UTC. Calls `refund` with ID `2914a359…da21` and returns 0.01 XLM to owner `GCFATH4K…QZUQ`, as documented. |
| On-chain conditions match the scenario | **Verified (one sample)** | Registration `7e3e71dd…89d7` escrows 6,000,000 stroops of native SAC with `FundingRoles(10900000, 1)`, role mask 0 and a 24 h expiry. |
| Deployed Wasm is the reviewed source | **Verified** | The deploy transaction `b29d18c3…1402` references code hash `0797e91a…5f0e`, which equals the documented build hash. The uploaded Wasm’s metadata reads rustc 1.100.1, soroban-sdk 30.0.0 and Stellar CLI 30.1.0, matching the repo pins. A clean rebuild of commit 7ebf5ce with Stellar CLI 30.1.0 (built from source) produced a 10,285-byte Wasm with SHA-256 0797e91a…5f0e, identical to the deployed code. The rebuild needed the wasm32v1-none target, which rust-toolchain.toml does not list (it lists wasm32-unknown-unknown), so a fresh machine fails until that target is added. |
| Atomicity (all transfers or none) | **Verified** | Each settlement is one operation containing every transfer; rollback is also shown by the contract unit test. |
| Escrow balance returned to zero; owner pre/post balances | **Not verified** | Transfers were checked, account balances were not. Plausible from the transfers. |
| `CoalitionSettled` and `CommitmentRefunded` event contents | **Not verified** | Horizon no longer serves result meta, and Stellar RPC was unreachable. |
| CPU and memory resource figures | **Not verified** | Same reason. |
| “Pre-expiry refund was rejected with error 9” | **Not verified** | No transaction hash is given for the failed attempt. |

**Stroops versus XLM.** One unit is 100,000 stroops, which is 0.01 XLM; the code and README are right. `evidence/testnet-settlements.md` lines 14 and 24 are wrong:

- Path B total: 10,900,000 stroops is **1.09 XLM**, not 10.9 XLM.
- Path A total: 11,000,000 stroops is **1.1 XLM**, not 11.0 XLM.
- Path B added amount: 9 units is **900,000 stroops (0.09 XLM)**, not 1,000,000 stroops (1.0 XLM).

On-chain amounts match the units model exactly; only the prose is wrong. This is LOW severity, but a judge who checks one number on an explorer will find it.

Transaction existence does not prove S-1 or S-2 are absent. The demo uses honest synthetic participants, so it cannot show that the conditions resist an outsider.

## Product comprehension

The page is polished and the first action is obvious, but a remote judge only sees a fixed simulation, and nothing they do changes what is computed.

**Actual browser interactions** (headless Chrome on the Vite build, before reading README or docs):

- Landing: “See what could move together.” Within about ten seconds it reads as: some pledges are stuck, here are the cheapest ways to unstick them. Purpose is understandable; the word “commitment” carries most of the meaning.
- Estuary: Path A (1 extra, 10 units) and Path B (2 extra, 9 units). Repair: two paths, both 17 units. Clinic: Path A 5 units / 2 people, Path B 8 units / 1 person. Selecting Path B updated the conditions panel (109 needed, 109 in path) and showed the toast “This proposal has not moved any funds.”
- “Execute selected path on Testnet” stayed disabled in every scenario. “Check testnet setup” reported that no local service is configured. The simulation and testnet states are worded clearly in the execution panel.
- “Reset scenario” changed nothing visible: the scenario data is never mutated, so reset only clears the selection.
- There is no way to add, remove or edit a commitment, so every visit computes the same two cards. To a judge this is indistinguishable from hard-coded output, which undercuts the “live search” label.
- The header shows a green-dot “TESTNET EXPERIENCE” badge even in pure simulation mode, which contradicts the execution panel.
- The 390 px mobile view rendered without layout breakage.

**Source and API inspection** (not browser):

- `npm run judge` with no `.local-state/` crashes with an `ENOENT` stack trace instead of a message.
- The testnet path needs Rust 1.100.1, the wasm target, Stellar CLI and Friendbot access, then deploys a fresh contract. A judge cannot reach the builder’s deployed experience, and the README confirms no visual browser walkthrough of the testnet flow was done.
- The signing service can be hosted safely only with a per-visitor budget, a rate limit, a job queue serialising the executor account, and pre-funded keys that are rotated. The alternative is moving signing to the browser with throwaway Friendbot keys, which is acceptable on testnet. See S-4.

**Fit with the competition.** The hackathon asks for a public repository and a testnet or mainnet deployment that judges can verify ([Lumenloop listing](https://lumenloop.com/events/stellar-hacks-full-orbit)). The contract qualifies. The interactive experience currently does not, because it needs the builder’s machine.

## Research and prior art

Stellar Raven was unavailable: this container’s network policy refuses `raven.stellar.org`, and the web fetcher is blocked by the site’s robots rules. The research below uses official Stellar documentation and primary project pages instead. Raven should be rerun from a machine that can reach it before submission.

| Topic | Finding for Ripple | Source |
| --- | --- | --- |
| Conditional commitments on classic Stellar | Claimable balances already give conditional, escrow-like payments with time predicates and AND/OR/NOT composition, but conditions are per-claimant time and signature predicates, never “if others commit”. Ripple’s cross-party conditions are not available natively. | [Claimable balances guide](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances), [CAP-23](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0023.md) |
| Assurance contracts / conditional crowdfunding | The Soroban crowdfund dapp challenge (target, deadline, refund if missed) is the canonical Stellar example. Ripple’s Funding-only scenarios are this pattern with subset selection added. | [Crowdfund challenge](https://soroban.stellar.org/dapps/dapp-challenges/challenge-0-crowdfund) |
| Off-chain conditional pledges | PledgeBank (“I’ll do it, but only if N others will too”) and Stanford’s Catalyst (threshold-triggered collective action) are the closest conceptual prior art. Both are single-threshold; neither settles money atomically. | [PledgeBank (P2P Foundation)](https://wiki.p2pfoundation.net/Pledgebank), [Catalyst, CSCW 2014](https://hci.stanford.edu/publications/paper.php?id=271) |
| Ecosystem escrow overlap | Trustless Work offers Soroban escrow infrastructure with single- and multi-release escrows and approver, service-provider and dispute-resolver roles. Its roles are authorised parties; Ripple’s are unverified labels. Ripple does not overlap on milestones or disputes, but Trustless Work is the obvious comparison a Stellar judge will make. | [Trustless Work docs index](https://docs.trustlesswork.com/trustless-work/llms.txt) |
| Atomic multi-party settlement | Soroban runs a whole invocation atomically, which Ripple uses correctly. Native multi-asset atomicity (SAC transfers plus DEX path payments) is the Stellar capability Ripple does not yet use: it forbids mixed assets entirely. | `lib.rs:197-204`; review |
| Authorization patterns | `require_auth` on the owner is correct for escrow. Nothing authorises roles or group membership, which is the root of S-1 and S-2. A role issuer that must authorise each role grant, or signs it as an attestation, is the standard fix. | `lib.rs:116` |
| Storage TTL and restoration | Persistent TTL extensions past the network maximum are clamped; Protocol 23 auto-restores archived persistent and instance entries listed in the transaction’s restore list, which RPC simulation fills. The doc examples give a mainnet max TTL of 3,110,400 ledgers (about 180 days) and a minimum persistent TTL of 2,073,600 (about 120 days). A 30-day maximum expiry fits well inside that. | [State archival](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/state-archival) |
| Intent matching and clearing | No Stellar project was found that clears multi-party conditional intents across different beneficiaries. That is where Ripple could be genuinely new, but the current contract cannot express it (A-1). | Searches of SCF and Stellar blog; not exhaustive |

**Past winners.** Documented Stellar challenge winners, such as Build Better on Stellar (a ticketing dApp, an e-commerce dApp, a game), are complete, usable products with a plain user story rather than protocol demos ([winners post](https://stellar.org/blog/developers/build-better-on-stellar-smart-contract-challenge-winners)). That post gives no scoring rubric, and Full Orbit publishes none either, so this is a weak signal, not a rule.

## Competitive assessment

Today Ripple is a well-built implementation of an existing pattern, an assurance contract with role checklists and subset selection. Its own framing (“coordination can be more than a threshold”) describes something the contract cannot yet do.

| Question | Assessment |
| --- | --- |
| 1. Invention or implementation of an existing pattern? | **Implementation.** Funding is a Kickstarter-style threshold, roles are a quorum checklist, and “which minimal subset unlocks it” is a small set-cover search. The new parts are the subset search and the alternatives UI. |
| 2. What can a user do that conventional crowdfunding cannot? | **Very little today.** They can see which small extra pledges would unlock a stuck campaign, and a campaign can require a role to be present. With S-1 and S-2 open, neither guarantee holds against an outsider. Ordinary crowdfunding also pays the beneficiary every pledge, while Ripple’s “cheapest path” pays it the least. |
| 3. Is Stellar structurally important? | **Not yet.** The contract uses one asset and one SAC transfer per member, which any smart-contract chain could do. Stellar becomes structural if coalitions span assets and payouts settle atomically through SAC and path payments, for example a supplier paid in USDC while a resident pledges XLM. |
| 4. Is the use case concrete and compelling? | **Partly.** The dock, workshop and clinic stories are clear but synthetic, and every scenario has one beneficiary, so the interdependence is cosmetic. |
| 5. Value beyond demonstrating the protocol? | **Limited.** No input, no editing and no own scenario; the experience is a guided tour of three fixed datasets. |
| 6. Breakthrough that most improves the chances | **Make commitments depend on each other, across different payees, and make that enforceable.** See Prioritized improvements, item 3. |

**Where Ripple could be genuinely new.** No Stellar project found settles a *ring* of conditional commitments where each party pays a different party, only if the others pay too: “the carpenter is paid if the lumber is paid for, the lumber co-op ships if the dock fund commits, the dock fund commits if a certified inspector signs”. Crowdfunding cannot express that, claimable balances cannot, and Trustless Work’s single-escrow model does not. Ripple’s discovery engine and atomic settlement already provide most of the machinery. What is missing is the condition language and the authorisation model.

## Prioritized improvements

Six changes, in order, give the largest gain for the work. Items 1 to 3 are the core revision behind the verdict; 4 to 6 make it judgeable. Submissions close **29 December 2026, 20:00 UTC** ([Lumenloop listing](https://lumenloop.com/events/stellar-hacks-full-orbit)), 11 days from this review. None of these were implemented, pending separate authorisation.

1. **Bind groups to a campaign record (fixes S-1, S-3).** Add `create_group(group, beneficiary, asset, role_issuer, settle_policy)`. `register` must match the group’s asset, and counted funding must be value that reaches a member of the group’s payee set. With that, sham self-routed funds no longer count. Settle either the maximal satisfiable set of escrowed members, or require that every included member opted into that coalition, so third parties cannot cherry-pick.
2. **Attested roles (fixes S-2).** Role bits come from the group’s `role_issuer`: either `role_issuer.require_auth()` inside `register`, or a separate `grant_role(addr, mask)` stored per group. Show the issuer in the UI (“medic, verified by the clinic”).
3. **One genuinely interdependent condition (fixes A-1, the differentiation gap).** Add `Requires(Vec<BytesN<32>>)` (“settle me only together with these commitments”) and allow different beneficiaries in one coalition. Then ship one scenario where each party pays a different party and nobody moves first, such as dock fund to carpenter, carpenter’s deposit to lumber co-op, inspector bond to the fund. Mirror the predicate in `mechanism.ts` so the search finds rings, not just top-ups. This is the demo moment ordinary crowdfunding cannot match.
4. **Make the executed coalition the discovered coalition (fixes A-2, A-3).** `/api/execute` should take the selected path’s commitment IDs from `findUnlockPaths` and register exactly those. Cap the search at 12 members and use ledger time, not a fixed `NOW`. Add the review’s O-1 to O-12 and R-01 to R-07 tests, with R-01 and R-02 inverted to expect rejection.
5. **Remote-judge path (fixes S-4 and the reproducibility gap).** Host the static build, and either sign in the browser with throwaway Friendbot keys (acceptable on testnet) or put the server signer behind a per-visitor budget, rate limit and a serialised job queue. Let the judge edit one amount or remove one commitment and watch the paths recompute, so the search is visibly live. Make the header badge reflect the real mode, and turn the `ENOENT` crash into a one-line instruction.
6. **Correct the evidence file and fill its gaps.** Fix the three XLM figures, record one failed testnet `settle` (an unsatisfied coalition) with its hash, and decode the events from RPC into the evidence file.

Stretch, only if 1 to 4 land early: allow mixed assets with SAC transfers plus a DEX path payment, so a coalition can clear across currencies. That is the strongest answer to “why Stellar”.

Re-review checklist after the revision: R-01 and R-02 fail to settle; a ring scenario settles atomically on testnet with its hash recorded; a judge on a clean machine completes one settlement without the builder; byte-for-byte Wasm rebuild matches the deployed hash.

## Sources

- Repository: [Faadil1/ripple](https://github.com/Faadil1/ripple) at `7ebf5ced7a1f4129570b8c27991e6527af7c699d`
- Horizon testnet records: [Path A settle](https://horizon-testnet.stellar.org/transactions/e438e1b7dc1966616751d693ced80c374b0f9c41440cdec666fec766b9c7d9e3/operations), [Path B settle](https://horizon-testnet.stellar.org/transactions/3ff5ad5a2212a2d9dcb7daf0b147878db84f9022004f97d57d1c10778ca1ed2b/operations), [Refund](https://horizon-testnet.stellar.org/transactions/7bdf9a3eecdd25de8f095b6baef8b3e387281ffbcd771fd1f13aff85ae070eaf/operations), [Path A registration](https://horizon-testnet.stellar.org/transactions/7e3e71dd93278a96b503e817aa0b9b6d4e165e677802a6d61e1c8ee6f48489d7/operations), [Contract deploy](https://horizon-testnet.stellar.org/transactions/b29d18c3a3e033198f3e355762af4673f3072e9b31763878fe0ac479c27c1402), [Wasm upload](https://horizon-testnet.stellar.org/transactions/be9dde663c36299463b20ce03774c3044a55e6fe7448a3b20da9caa3e010dedf)
- Stellar docs: [State archival](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/state-archival), [Claimable balances](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances), [CAP-23](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0023.md), [Crowdfund dapp challenge](https://soroban.stellar.org/dapps/dapp-challenges/challenge-0-crowdfund)
- Competition: [Stellar Hacks: Full Orbit (Lumenloop)](https://lumenloop.com/events/stellar-hacks-full-orbit); the [DoraHacks page](https://dorahacks.io/hackathon/stellar-hacks-full-orbit) could not be fetched
- Prior art: [Trustless Work docs](https://docs.trustlesswork.com/trustless-work/llms.txt), [PledgeBank](https://wiki.p2pfoundation.net/Pledgebank), [Catalyst (Stanford HCI)](https://hci.stanford.edu/publications/paper.php?id=271), [Build Better on Stellar winners](https://stellar.org/blog/developers/build-better-on-stellar-smart-contract-challenge-winners)
- Review test files: `ripple-phase4b/review-tests/oracle.test.ts` and `ripple-phase4b/review-tests/adversarial.rs` in the project files
