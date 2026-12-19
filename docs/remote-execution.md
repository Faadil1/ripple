# Remote execution: architecture and readiness

**Status:** the execution service runs on loopback only. It has the controls below and was qualified locally. It has **not** been exposed publicly, and must not be until the public-deployment items are in place.

## Current service (`tools/testnet.ts serve`)

| Control | Implementation |
|---|---|
| Isolated identities | Fresh Friendbot-funded testnet keys per setup, separate from Phase 4A. Secrets only in `.local-state/phase4c/testnet.json` (0600, gitignored). The browser never receives a key. |
| Validated requests | `POST /api/prepare` accepts only `{config: {cVariant ∈ known variants, removed ⊆ A-F, amended ⊆ {D,E,F} → 1..99}, letters}`; `POST /api/execute` only `{runId: 24 hex, coalition: ≤12 × 64 hex}`. Bodies ≤ 4 KB, `application/json` only. |
| No client-chosen transfers | The server rebuilds the scenario, re-runs discovery and stores the run. Execute accepts only the exact canonical coalition of a prepared run (10-minute TTL, single use). Before signing, every member is read back from chain and re-verified with ledger time. |
| Concurrency | One execution in flight (the executor account's sequence number is never shared between concurrent transactions). Others get HTTP 429. |
| Budgets | Per client address: 3 executions/hour (`RIPPLE_CLIENT_HOURLY`). Global: 20/day (`RIPPLE_DAILY_BUDGET`). At most 20 pending prepared runs. Each run costs roughly 1.1 test XLM in escrowed amounts plus fees. |
| Network surface | Binds 127.0.0.1; rejects unexpected `Host` (DNS rebinding) and cross-origin `Origin`. Static files served with a containment check. |
| Testnet only | RPC, Horizon and Friendbot URLs are testnet; there is no mainnet path. |

## Public deployment design (not enabled)

1. Static UI on a CDN. It works without the service as a labelled local simulation.
2. A separate executor service in a container with only testnet egress, behind a reverse proxy that terminates TLS and adds: per-IP and global rate limits at the edge, a proof-of-work or CAPTCHA challenge before `/api/prepare`, request logging without secrets.
3. A persistent job queue (one worker) instead of the in-memory lock, so the executor sequence number is serialised across restarts; idempotent run IDs.
4. Key hygiene: a hot wallet per role with a balance cap, auto-refilled from Friendbot by a scheduled job; rotation by re-running setup into a new state file; alerts when the executor balance falls below a floor.
5. Budget persistence (the counters above are in memory today).
6. An alternative that removes server-side keys entirely: the browser generates throwaway testnet keys, funds them with Friendbot and signs every role itself. This is acceptable on testnet and avoids a shared signer, at the cost of about 10 Friendbot calls per visitor.

Until items 2–5 exist, run the experience locally with `npm run judge`.
