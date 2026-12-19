# Evidence register

- [Phase 4 closeout and canonical qualified deployment](phase4-closeout/README.md): independent review archive, Phase 4D consent verification, Wasm provenance, raw Phase 4F qualification, and canonical Testnet artifact.

**Phase 4D (current deployment, consent integrity):** see [phase4d/README.md](phase4d/README.md) for contract `CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`.

**Phase 4C (mechanism revision):** see [phase4c/README.md](phase4c/README.md) for the revised contract `CBNTUFDAZR2KJXE7Q4PNDZ7GI2GRPOLY6O2VECC5V6JRV6PLGV3KOJDS`, test results, testnet transactions and the browser walkthrough. The Phase 4A register below is kept as history; its role and threshold conditions were replaced after the Phase 4B review.

## Phase 4A

Evidence distinguishes deterministic local tests, contract unit tests, and confirmed Stellar Testnet transactions. The earlier mechanism archive was absent from the initially empty repository; this implementation is clean-room and does not claim to reproduce the earlier eight tests or reported 250-case experiment.

## Experiment status

| Experiment | Status | Result and limit |
|---|---|---|
| EXP-01 Algorithmic correctness | PASS | Six TypeScript tests include 250 seeded bounded cases checked against a separately implemented exhaustive oracle. See `npm run check`. This verifies the clean-room implementation only. |
| EXP-02 Alternative unlock paths | PASS | Estuary Dock Path A adds 10 units from one participant; Path B adds 9 units from two participants. Both unlock the same 100 target units and are inclusion-minimal among the finite scenario commitments. |
| EXP-03 Independent contract verification | PASS | Seven Soroban tests reject incomplete funding/roles, duplicate IDs, unauthorized registration, replay and underfunded escrow. Both valid alternatives also settled on testnet. Negative alternatives were tested in the contract harness, not sent as live failed testnet transactions. |
| EXP-04 Atomic settlement | PASS | Paths A and B were independently registered and settled. Both transactions succeeded; escrow returned to zero, beneficiary balance rose by the exact coalition amount, and contract events identify the settled IDs and total. See [testnet settlement evidence](testnet-settlements.md). |
| EXP-05 Adversarial settlement | PASS | Soroban unit tests cover unsatisfied conditions, duplicate IDs, duplicate registration, unauthorized registration, insufficient escrow, replay, expiry, and failed later transfer rollback. These cases have not all been replayed as public testnet transactions. |
| EXP-06 Expiration and refund | PASS | A one-unit synthetic commitment was escrowed, held until Horizon's testnet close time passed expiry, then refunded. The pre-expiry attempt was rejected; successful refund returned 100,000 stroops to the same owner, emitted `CommitmentRefunded`, and cleared escrow. An earlier short-expiry timing attempt was recovered in a second confirmed refund. See [refund evidence](testnet-refunds.md). |
| EXP-07 Resource qualification | PASS (bounded) | Actual settlement diagnostics were read from the confirmed Path A (3 commitments) and Path B (4 commitments) transactions. Measured CPU/memory are in `testnet-settlements.md`. Four is the evidence-backed demo limit; contract hard limit remains 12, which is not resource-qualified. |
| EXP-08 Autonomous judging | PASS (local service) | One visitor selects either path and the loopback testnet service registers isolated synthetic identities, settles, and returns public transaction evidence. Both paths were run end to end without external participants. Only Estuary is wired to testnet; the other two scenarios are explicitly local simulations. |

## Reproduction environment

Exact versions inspected on the implementation machine:

```text
Node.js v24.24.0
npm 11.21.3
TypeScript 5.9.3
tsx 4.20.6
Vite 7.3.8
@stellar/stellar-sdk 17.5.0
Rust 1.100.1
soroban-sdk 30.0.0
Stellar CLI 30.1.0
Stellar XDR 30.0.0
```

Run from the repository root:

```sh
npm ci
npm run check
npm run testnet:setup   # creates isolated fresh testnet identities and deploys once
npm run judge           # loopback-only autonomous experience
```

`npm run testnet:setup` requires Rust/WASM target, Stellar CLI, and network access. It writes secret keys only to `.local-state/testnet.json` (mode 0600), which is gitignored. The setup intentionally refuses to overwrite an existing setup. Preserve that file locally if reusing the deployed contract. Use `npm run testnet:refund-demo` for the separate expiry test; it temporarily escrows one testnet unit and waits for testnet ledger time to pass its deadline.

Executed checks:

```text
npm run check                                      PASS (6 tests; 250 oracle cases; Vite production build)
cargo test --locked --manifest-path contract/Cargo.toml  PASS (7 tests; 0 doctests)
stellar contract build --manifest-path contract/Cargo.toml --locked  PASS (10,285-byte optimized Wasm)
cargo fmt --manifest-path contract/Cargo.toml -- --check  PASS
npm audit --json                                   PASS (0 vulnerabilities after Vite 7.3.8 upgrade)
npm run testnet:setup                              PASS (isolated identities; contract deployed)
npm run judge                                      PASS (loopback service served and API status verified)
npm run testnet:refund-demo                        PASS (confirmed expiry and refund)
npm run testnet:refund-id -- <commitment-id-hex>   PASS (recovered earlier expired test escrow)
```

Both settlement paths were submitted through `/api/execute` with isolated synthetic identities. Cross-origin requests were rejected by the service without submitting a transaction. Safari UI automation was unavailable for the local URL, so EXP-08 is verified at the served-service and API layer; no claim of a visual browser walkthrough is made.

## Failed and corrected experiments

- Initial dependency lock resolved Vite 7.2.2; `npm audit` reported a critical advisory. Vite was upgraded and pinned to 7.3.8; a fresh audit reported zero vulnerabilities.
- First Rust compile surfaced Soroban enum/event API mismatches. These were corrected, and all seven contract tests now pass.
- The first successful settlement evidence decoder compared an XDR `ContractId` with a string and returned an empty event list. The code now encodes the contract address correctly; a later Path A transaction includes the decoded `CoalitionSettled` event. The Path B event remains independently visible in Stellar RPC transaction XDR.
- A refund attempt first failed an RPC account lookup; a short-expiry retry observed `NotExpired` because the testnet ledger timestamp lagged the host clock. The runner now waits for Horizon's closed ledger timestamp rather than local wall time. Both expired commitments were subsequently refunded and their public evidence is recorded.

## Known evidence limits

- No production security audit, formal verification, or mainnet operation.
- Resource evidence covers only 3 and 4 commitment successful settlements. The contract accepts at most 12 IDs; sizes 5–12 are unqualified.
- No live testnet invalid-settlement transaction has been submitted; invalid behavior is verified in contract unit tests.
- Only Estuary Dock has a live execution path. Makers' Workshop and After-hours Clinic are local simulations.
- Persistent storage archival and restore beyond the configured TTL extension have not been tested.
- No private keys, seeds, or credentials belong in this repository. Testnet ledger activity and balances are public; the product makes no privacy claim.
