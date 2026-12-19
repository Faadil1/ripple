# Ripple

Ripple finds and settles **deals that only work together**. Each commitment is an escrowed promise by one party to pay a different party, but only if specific other commitments are settled in the same transaction. Dependencies can loop, so often nobody can move first. Ripple's discovery engine searches for the combinations of commitments that make every condition true at once, and a Soroban contract on Stellar re-verifies the chosen combination itself and settles it atomically: every payment happens, or none does.

This branch is the **Phase 4C core mechanism revision**, responding to the accepted [Phase 4B independent review](review/phase4b/Ripple-Phase-4B-independent-review.md), with the **Phase 4D consent integrity patch**: owners' signatures now bind every coalition member's registered condition, not only the payment IDs ([threat model](docs/consent-integrity.md), [evidence](evidence/phase4d/README.md)). Testnet only; every participant is synthetic; no real funds.

## What it enables beyond conditional crowdfunding

A crowdfunding pledge waits for one total to reach one beneficiary. In Ripple each commitment names the **specific** commitments it depends on (by a content address bound to their exact terms), each can pay a **different beneficiary**, conditions combine with AND/OR, and dependencies may be **cyclic**. The engine discovers which *new* offers would close a loop, presents the alternative ways to do it, and the contract settles the whole loop in one Stellar transaction only if every owner signed that exact coalition under those exact conditions. Neither crowdfunding nor claimable balances can express "I pay the carpenter if the carpenter pays the barge if the barge's return trip is paid by the cannery, or by the market and the oyster farm together".

## Hidden Cooperation / 001

| | Owner → Beneficiary | Units | Requires |
|---|---|---:|---|
| A | Residents' dock fund → Dock carpenter | 40 | B |
| B | Dock carpenter → Timber barge operator | 35 | C |
| C | Timber barge operator → Lumber mill | 25 | D OR (E AND F) |
| D | Fish cannery → Timber barge operator | 10 | A |
| E | Fish market → Timber barge operator | 4 | A |
| F | Oyster farm → Timber barge operator | 5 | A |

A, B, C are escrowed and blocked. D, E, F are hypothetical offers. Discovery computes two inclusion-minimal paths: **add D** (1 commitment, 10 additional units, 100 existing units unlocked, 110 executable) or **add E and F** (2 commitments, 9 additional units, 100 unlocked, 109 executable). E or F alone does not work. One unit = 100,000 stroops = 0.01 XLM. "Unlocked" is gross commitment value, not profit. Full rationale: [docs/mechanism.md](docs/mechanism.md#5-canonical-scenario-hidden-cooperation--001).

## Run it

Node 24 (tested on 24.24.0), npm, and for the contract Rust 1.100.1 (pinned in `rust-toolchain.toml`, which installs `wasm32v1-none`) and Stellar CLI 30.1.0.

```sh
npm ci
npm run check            # 41 TypeScript tests + type check + production build
npm run contract:test    # 42 contract tests incl. engine/contract equivalence and consent integrity
npm run judge            # http://127.0.0.1:4173 — local simulation until testnet is set up
```

To execute on Stellar Testnet with your own fresh synthetic identities and a new contract:

```sh
npm run testnet:setup    # Friendbot-funded identities, stellar contract build, deploy
npm run judge            # header switches to "STELLAR TESTNET · SERVICE CONNECTED"
npm run testnet:qualify  # optional: both paths, a rejected coalition, refunds → evidence/phase4c/
```

In the page: read why A, B, C are blocked; withdraw or restore commitments, change C's condition or amend D/E/F and watch discovery recompute; select a path; **Prepare** (the service re-runs discovery with the real testnet identities and shows the exact IDs); **Execute** (registers, reads every condition back, checks the digest against the contract's own, collects every owner's signature on it, settles); inspect the transaction, transfers, balances, states and events.

Clean-checkout Wasm build and its SHA-256: [evidence/phase4c/README.md](evidence/phase4c/README.md#2-reproducible-build); current deployment (Phase 4D): `CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`, Wasm `a37b827b…a579`.

## Documents

- [Mechanism specification](docs/mechanism.md): objects, condition language, settlement, discovery bounds, objective.
- [Security remediation matrix](docs/security-remediation.md): every Phase 4B finding and the test that enforces its fix.
- [Consent integrity threat model](docs/consent-integrity.md) and [response to the Phase 4C review](review/phase4c-response.md).
- [Remote execution readiness](docs/remote-execution.md): controls in the loopback service and the public-deployment design.
- [Phase 4D evidence](evidence/phase4d/README.md): new contract, both paths, forged-consent rejections, walkthrough.
- [Phase 4C evidence](evidence/phase4c/README.md): test counts, oracle and equivalence results, testnet deployment and transactions, browser walkthrough.
- Phase 4A history: [architecture](docs/architecture.md), [settlements](evidence/testnet-settlements.md) (stroops corrected), [refunds](evidence/testnet-refunds.md). The Phase 4A contract `CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I` is left untouched.

## Trust boundaries

- Discovery (TypeScript, browser or service) is an untrusted proposer.
- The contract checks everything itself: canonical coalition, statuses, ledger-time expiry, group and asset, every condition, and every owner's authorisation of the digest of the exact coalition and its registered conditions. There is no admin, upgrade or redirect function.
- Testnet signing keys live only in the loopback service's ignored state file. Never use mainnet; never commit keys.
