# Ripple

Ripple explores how conditional commitments can become executable together. It discovers compatible coalitions, explains blocked conditions, and compares minimal ways to unlock them. Discovery is an untrusted proposal; the Soroban escrow contract independently checks conditions before releasing funds.

This repository is a clean-room Phase 4A implementation. The earlier algorithmic archive described in the mandate was not present in this empty repository, so its eight tests and 250-case spike have not been imported or independently reproduced. The current implementation and evidence below are new.

## Current status

The deterministic discovery engine, synthetic judging interface, escrow contract, and isolated loopback testnet service are implemented. Both Estuary alternatives have settled on Stellar Testnet with balance and event evidence. Expiry/refund has also been demonstrated. Resource measurements cover coalitions of three and four; the service treats four as its supported maximum. This implementation is not self-certified as accepted; see the remaining limits in [the evidence register](evidence/README.md).

## Run the local judging experience

Requirements recorded on the implementation machine: Node `v24.24.0`, npm `11.21.3`. Exact JavaScript dependency versions are pinned in `package.json` and `package-lock.json`.

For local discovery only, run `npm ci`, `npm run check`, then `npm run dev`. This mode is clearly labeled as a local simulation and does not submit transactions.

For the autonomous testnet judging experience, install the pinned Rust toolchain and Stellar CLI, then run:

```sh
npm ci
npm run testnet:setup
npm run judge
```

`testnet:setup` funds isolated synthetic testnet identities with Friendbot, builds and deploys the contract once, and stores signing keys only in ignored `.local-state/testnet.json` with restrictive permissions. `judge` serves the built experience on `http://127.0.0.1:4173`. Select Estuary Dock, compare Path A (one additional 10-unit commitment) with Path B (two additional commitments totaling 9 units), choose a path, then use the explicit testnet settlement action. The browser receives public evidence only. Reset creates a fresh synthetic proposal; repeated execution uses new unique IDs. The separate scenarios remain labeled simulations and are not currently wired to settlement.

## Mechanism

The TypeScript engine supports positive monotone contribution thresholds, required role sets, and their conjunction. A role is a participant capability label. Every commitment in a coalition is conditional on the same aggregate coalition amount and/or the presence of its listed required roles. A coalition must share a cooperation group and asset, contain unique unexpired commitments, and have available or escrowed status.

`discoverFeasibleCoalitions` exhaustively evaluates up to 16 commitments. `findUnlockPaths` considers up to 16 compatible additions and returns inclusion-minimal additional subsets, sorted by added amount, additional participant count, subset size, and ID. Its result is complete only within the supplied finite scenario and these bounds. It does not prove a globally optimal coalition across an unbounded participant population.

The Estuary Dock synthetic scenario has two target commitments worth 100 units. Both require at least 109 total units and a steward role. Path A adds one 10-unit steward commitment. Path B adds two steward commitments totaling 9 units. Both are minimal in this finite scenario and unlock the same 100 units of target commitments; Path B costs one fewer unit while asking for one additional participant. On testnet, one displayed unit is 100,000 stroops (0.01 XLM).

## Architecture and trust boundaries

- Browser: presents the synthetic scenarios and deterministic discovery output. It has no signing keys. It calls a loopback-only service to request testnet execution and receives public transaction evidence.
- Discovery engine: local TypeScript and untrusted. A solver result never authorizes a transfer.
- Soroban contract: Rust contract registers owner-authorized commitments, escrows the selected Stellar Asset Contract token, checks submitted coalition IDs, conditions, role union, expiry and state, transfers every amount to its fixed beneficiary, and emits events. Refunds are possible after expiry.
- Testnet identities: provisioned by the local service, outside the browser and git. Secret keys are confined to ignored `.local-state/testnet.json`.

All amounts are positive integer base units represented as signed 128-bit integers on chain. There is no floating-point arithmetic, multiplication, or division in settlement. Coalition size is hard-bounded on chain to 12; the testnet demo currently supports four based on measured 3- and 4-member transactions. Discovery searches are bounded to 16 commitments/additions. Each contract commitment is stored as a persistent Soroban entry and the contract extends its TTL when written; archival/restore procedures and long-term storage economics remain to be qualified. Conditions are evaluated against the submitted coalition only. The contract checks feasibility; it does not prove that a coalition is minimal or globally optimal.

Authorization: `register` requires the commitment owner's authorization and makes an SAC transfer into the contract. `settle` is permissionless after all stored conditions pass; beneficiaries and amounts are immutable once registered. `refund` is permissionless after expiry and always returns funds to the stored owner. The contract has no admin, upgrade, or arbitrary transfer method. Stellar ledger data is public; Ripple makes no privacy claim.

## Contract development

The Rust contract depends on Soroban SDK `30.0.0`; the JS SDK is pinned separately. A compatible Rust toolchain and Stellar CLI are required. Once installed:

```sh
cd contract
cargo test --locked
stellar contract build
```

The testnet contract ID, settlement hashes, balances, events, resource measurements, commands, and known evidence gaps are in [the evidence register](evidence/README.md) and [settlement record](evidence/testnet-settlements.md). Never use mainnet. Do not put private keys, account seeds, `.env` files, or funded wallet material in git. See [architecture](docs/architecture.md) for semantics and invariants.
