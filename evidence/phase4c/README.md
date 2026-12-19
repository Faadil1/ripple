# Phase 4C evidence

Revision of the core mechanism after the [Phase 4B review](../../review/phase4b/Ripple-Phase-4B-independent-review.md) (verdict RETURN_FOR_CORE_MECHANISM_REVISION). Every participant below is a synthetic Stellar Testnet identity created for this phase and funded by Friendbot. No mainnet, real funds or external people were involved. Recorded 2026-12-18.

Raw records in this folder: [deployment.json](deployment.json), [path-D.json](path-D.json), [path-EF.json](path-EF.json), [incompatible-ABCE.json](incompatible-ABCE.json), [refund.json](refund.json), [cleanup-withdrawals.json](cleanup-withdrawals.json), [walkthrough/](walkthrough/).

## 1. Checks

| Check | Command | Result |
|---|---|---|
| TypeScript tests | `npm test` | 35 / 35 pass |
| Type check, production build | `npx tsc --noEmit`, `npm run build` | pass (JS 276 KB, 72 KB gzip) |
| Contract tests | `npm run contract:test` (`cargo test --locked`) | 32 / 32 pass |
| Formatting, lint | `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` | clean |
| Dependencies | `npm audit` | 0 vulnerabilities |
| Clean-checkout Wasm | see section 2 | SHA-256 `6ce6a19d…f5b0`, deployed byte-identical |

### Tests by category

| Category | Where |
|---|---|
| Phase 4B oracle O-1…O-12, imported and re-targeted | `src/phase4b-oracle.test.ts` (originals unmodified in `review/phase4b/original/`) |
| Phase 4B adversarial R-01…R-07; R-01, R-02, R-03 inverted (attacks now fail) | `contract/src/phase4b_regression.rs` |
| Cyclic dependencies; AND / OR; E alone and F alone fail; removal changes the result | `contract/src/test.rs`, `src/core/mechanism.test.ts` |
| ID substitution and squatting; amended terms break references | both suites |
| Unauthorized group creation, registration, recipient outside group policy | `test.rs` |
| Unrelated, self-routed and gross-vs-net funding | `test.rs`, `mechanism.test.ts` |
| Forged roles | removed from the language; R-03 asserts no role input exists |
| Unauthorized coalition selection: every owner must sign the exact digest; one auth per owner | `test.rs` (`mock_auths` with the exact digest, wrong digest rejected) |
| Expired, refunded, settled (consumed), duplicate, empty, non-canonical coalitions | both suites |
| Amount, expiry, recipient manipulation; mixed groups and assets | both suites |
| Maximum coalition 12 settles, 13 rejected; malformed and over-deep conditions | `test.rs` |
| Atomic rollback on a failing transfer | `test.rs` |
| Content-address known-answer vectors | `fixtures/kat-*.txt`, checked in Rust and TypeScript |
| Engine/contract equivalence | `fixtures/equivalence.json` replayed by `contract/src/equivalence.rs` |

### Randomized and differential results

- **Oracle.** `discover()` is compared with an independently written exhaustive oracle on 2,000 seeded random pools (1,082 with valid targets, 443 with at least one path, 631 proposals, 0 bound-exceeded) plus 40 larger pools of 14 to 17 commitments (15 with paths). No discrepancies.
- **Engine/contract equivalence.** 400 generated cases: 2,304 registrations and 3,362 settlement attempts (220 successful, 20 distinct outcome kinds) give the same commitment IDs, the same error codes and the same totals in the TypeScript engine and in the Soroban contract. No discrepancies.
- **Discovery cost.** Worst case within the declared bound (16 candidates, never feasible): 63,019 subsets in 210 ms. Hidden Cooperation: under 5 ms.

### Resource usage

| Measurement | CPU instructions | Memory bytes | Source |
|---|---:|---:|---|
| Settle, maximum coalition of 12 | 5,194,637 | 1,367,793 | contract test budget (host, not Wasm) |
| Settle, path D (4 commitments) | 5,986,801 | 1,488,192 | testnet `core_metrics` |
| Settle, path E + F (5 commitments) | 7,379,289 | 1,550,427 | testnet `core_metrics` |

Path D declared 6,441,862 instructions, 720 read bytes, 3,872 write bytes; fee charged 38,197 stroops. Path E + F declared 7,964,528 instructions, 864 read bytes, 4,616 write bytes; fee charged 45,532 stroops. Both are far under the per-transaction instruction limit. A 12-member coalition has not been executed on testnet; the host measurement above is the evidence for that limit.

## 2. Reproducible build

From a fresh clone of this branch with Rust 1.100.1 (the pinned toolchain adds `wasm32v1-none`) and Stellar CLI 30.1.0:

```sh
git clone --branch phase4c/core-mechanism-revision https://github.com/Faadil1/ripple && cd ripple
stellar contract build --manifest-path contract/Cargo.toml --locked --out-dir contract/out
sha256sum contract/out/ripple_escrow.wasm
# 6ce6a19df17b054873ea3be3ff9d4e6dd4f4d2547653908e61b31d045e8ff5b0  (18,596 bytes)
```

`cargo build --target wasm32v1-none` alone is refused by soroban-sdk 30; use the CLI as above. Building the CLI from source needs `libdbus-1-dev`, `libudev-dev` and `pkg-config`, and on small machines `-j2`.

## 3. Testnet deployment

| | |
|---|---|
| Contract | [`CBNTUFDAZR2KJXE7Q4PNDZ7GI2GRPOLY6O2VECC5V6JRV6PLGV3KOJDS`](https://stellar.expert/explorer/testnet/contract/CBNTUFDAZR2KJXE7Q4PNDZ7GI2GRPOLY6O2VECC5V6JRV6PLGV3KOJDS) |
| Wasm SHA-256 | `6ce6a19df17b054873ea3be3ff9d4e6dd4f4d2547653908e61b31d045e8ff5b0` (identical to the clean-checkout build) |
| Wasm upload tx | [`2f0c754b…b190`](https://stellar.expert/explorer/testnet/tx/2f0c754b73bcfa42b5cd2638bcdd87439074209c3c0c4a9bc15b811c2a40b190) |
| Deploy tx | [`291a80f3…fa0d`](https://stellar.expert/explorer/testnet/tx/291a80f316b09a81ef2ffb873b7044751a3511abfc0d1cbd550dcb8f688cfa0d) |
| Asset | native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Admin / upgrade | none |

The Phase 4A contract `CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I` and its evidence are untouched. Synthetic identities (public keys only) are in [deployment.json](deployment.json). One unit = 100,000 stroops = 0.01 XLM.

## 4. Hidden Cooperation on testnet

Each path ran independently with a fresh group: the coordinator created the group, each owner registered and escrowed their own commitment, the service read every commitment back from the contract and checked its exact terms and the coalition's conditions, then every owner signed the settlement digest and one `settle` call moved all funds.

### Path D: 1 addition, 10 additional units, 100 unlocked, 110 executable

Settlement [`d6dc92d0…483a`](https://stellar.expert/explorer/testnet/tx/d6dc92d090f55029573e5a38b3f1de46919ba21ff3cc900c31d4643dbeac483a), ledger 6,315,046, digest `03ea654d…fbe7`, group `12e5a087…f6a7`.

| | ID | Owner → Beneficiary | Stroops | Requires |
|---|---|---|---:|---|
| A | `4b2348ad…ecc5` | Residents' dock fund → Dock carpenter | 4,000,000 | B |
| B | `42b817ee…fa3e` | Dock carpenter → Timber barge operator | 3,500,000 | C |
| C | `341d9b19…7aa1` | Timber barge operator → Lumber mill | 2,500,000 | D OR (E AND F) |
| D | `0e00363b…83d2` | Fish cannery → Timber barge operator | 1,000,000 | A |

Balances (stroops) before → after settlement: carpenter +4,000,000, barge +4,500,000, mill +2,500,000; contract escrow −11,000,000. The contract returned 11,000,000. Events: 4 SAC `transfer` and 1 `coalition_settled`. All four commitments read back `Settled`.

### Path E + F: 2 additions, 9 additional units, 100 unlocked, 109 executable

Settlement [`01114e02…6560`](https://stellar.expert/explorer/testnet/tx/01114e02db5136f9052111a332f842079f9353e4157dff725ca928303b7a6560), ledger 6,315,054, digest `5ab6a6f4…1318`, group `56536374…8312`.

| | ID | Owner → Beneficiary | Stroops | Requires |
|---|---|---|---:|---|
| A | `7b150f84…7c7d` | Residents' dock fund → Dock carpenter | 4,000,000 | B |
| B | `709c3fce…2174` | Dock carpenter → Timber barge operator | 3,500,000 | C |
| C | `370b3c28…355c` | Timber barge operator → Lumber mill | 2,500,000 | D OR (E AND F) |
| E | `3041b26b…ba53` | Fish market → Timber barge operator | 400,000 | A |
| F | `5f28207d…079e` | Oyster farm → Timber barge operator | 500,000 | A |

Carpenter +4,000,000, barge +4,400,000, mill +2,500,000; contract escrow −10,900,000; return value 10,900,000; 5 `transfer` and 1 `coalition_settled` events; all five `Settled`. Full IDs, registration hashes and balances are in the JSON files.

### Incompatible coalition {A, B, C, E} is rejected

A fresh group with A, B, C and E registered. E alone does not satisfy C's `D OR (E AND F)`.

- Simulation: `HostError: Error(Contract, #13)` (UnsatisfiedCondition).
- A real transaction was then submitted with an explicit read-only footprint so that the rejection is on the ledger: [`d444e0bc…257b`](https://stellar.expert/explorer/testnet/tx/d444e0bc8441e213fe8818106ad2195840ad324988a0b8f007da5cbec902257b), status `FAILED`, diagnostic `Error(Contract, #13)`. It is a genuine failed transaction, not a constructed hash.
- Contract escrow before and after: 32,400,000 stroops (unchanged); A, B, C, E all still `Escrowed`. Each owner then withdrew their own commitment (hashes in the JSON).
- Conditions are checked before any signature is requested, so a bad coalition fails without anyone being asked to sign.

### Expiry refund

A one-unit commitment D with a 60 s expiry: an early refund attempt by a non-owner was refused because it needs the owner's signature; after ledger time passed expiry, a permissionless refund [`04cedca7…93b1`](https://stellar.expert/explorer/testnet/tx/04cedca75b11a7cd537bbcf7237d147a69b922dac9e405c5d921cf6f042693b1) returned 1,000,000 stroops to the cannery and emitted `commitment_refunded` with `withdrawn: false`.

### Other transactions on this contract

- A first qualification run, before the read-back check was fixed in the tool, also settled both paths ([`49d71bcd…e2c6`](https://stellar.expert/explorer/testnet/tx/49d71bcd6847a2a70628f3a0f4ac2d504f34a98f8408908173c6f28b274ee2c6), [`7bb2c6e6…abe8`](https://stellar.expert/explorer/testnet/tx/7bb2c6e641fc865ef9f8bdb280a6c9db3d32f47925b33842bbb4dc8d1c30abe8)) and produced another real failed settle ([`6689a4b9…5c32`](https://stellar.expert/explorer/testnet/tx/6689a4b9e073b6c11a3866054f05864a6ff4fd445862a9bc06025f336e8b5c32), `Error(Contract, #13)`).
- Two earlier attempts stopped after registration because of tool decoding bugs (now fixed). Their eight escrowed commitments were withdrawn by their owners; see [cleanup-withdrawals.json](cleanup-withdrawals.json).
- Two browser-walkthrough executions settled path E + F ([`f3a40593…cfbe`](https://stellar.expert/explorer/testnet/tx/f3a4059347cade1387288e929dfb4678f7c88141eb65932cc09b971863d5cfbe), [`782fc4d5…99aa`](https://stellar.expert/explorer/testnet/tx/782fc4d5953ba572dbc5b44f81b4468efafcf82916a1a922127b8c3a353799aa)).

After these, no commitment on the contract is left `Escrowed`.

## 5. Browser walkthrough

`tools/browser-walkthrough.ts` drives headless Chrome against `npm run judge`. Results in [walkthrough/report-simulation.json](walkthrough/report-simulation.json) (no service) and [walkthrough/report-testnet.json](walkthrough/report-testnet.json) (service connected); screenshots are from the testnet run.

| Step | Result |
|---|---|
| Initial | Badge shows the real mode (`LOCAL SIMULATION` without a service, `STELLAR TESTNET · SERVICE CONNECTED` with one). Why-blocked panel shows that C needs D OR (E AND F). Paths: D, E + F |
| Remove D | Only E + F remains |
| C requires D AND E AND F | Only D + E + F |
| Amend D to 11 units | D's ID changes and C's reference no longer matches, so only E + F remains |
| Select E + F, Prepare | Service re-runs discovery with the real testnet identities and shows the exact IDs and digest. Disabled in simulation mode |
| Execute | Settled on testnet in ledger 6,315,107 (`782fc4d5…99aa`), with transfers, balances, states, events and resources shown, linked to the explorer |
| Mobile 390 px | No horizontal overflow |

The startup crash from Phase 4B is fixed: the service starts without state, reports `configured: false`, and the page falls back to simulation with that label.

## 6. Manual security checks of the loopback service

- `GET /..%2f.local-state/x` → 400; a foreign `Host` header → 421; bodies over 4 KB rejected; `config` must have exactly the three known keys.
- Execute accepts only a run ID prepared by the service and the identical coalition; anything else is rejected before any transaction.
- Per-client 3 per hour, 20 per day, one execution at a time, prepared runs expire after 10 minutes.
- Secret keys exist only in `.local-state/phase4c/testnet.json` (mode 0600, git-ignored). A scan of `evidence/`, `docs/`, `src/`, `tools/` and `README.md` for Stellar secret-key patterns finds none.
- The service binds to 127.0.0.1 only. It is not suitable for public exposure; see [docs/remote-execution.md](../../docs/remote-execution.md).

## 7. Limitations

- Discovery is exhaustive only within its bounds (at most 16 eligible candidates, coalitions of at most 12). Beyond that it says the bound was exceeded rather than guessing. It knows nothing about commitments outside the pool it is given.
- One asset per group. The multi-asset SAC / DEX extension was not started.
- Remote execution for the public is designed, not deployed.
- Node 22.23.5 was used here; the repository asks for Node 24 or later and Phase 4A used 24.24.0.
- Testnet resets will erase the contract and history; the JSON records and explorer links are the durable copy.
