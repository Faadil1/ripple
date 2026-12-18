# Phase 4A architecture and assumptions

> **Superseded in Phase 4C.** The current design is in [mechanism.md](mechanism.md) and the review responses in [security-remediation.md](security-remediation.md). This page describes the Phase 4A contract `CAAHSPF5…DQV3I` and is kept as history.

## Commitment semantics

A commitment is an immutable promise to transfer one positive integer amount of one asset to one beneficiary if its conditions pass before expiry. Registration requires the owner to authorize escrow. Status is one-way: `Escrowed → Settled` or `Escrowed → Refunded`. A refunded or settled ID is never reusable.

The first condition templates are:

1. Funding: coalition escrow total is at least `min_total`.
2. Roles: bitwise union of member roles contains every bit in `required_roles`.
3. FundingRoles: both previous predicates pass.

Conditions are positive and monotone: adding commitments or role bits cannot make a satisfied funding or role predicate false. On-chain role masks have 32 role bits; the Estuary testnet adapter maps the steward role to bit 0 and synthetic participant role masks to that bit. A coalition must share a group identifier and token contract. Each member's predicates are evaluated against the same aggregate amount and role union. The contract makes no claim that a solver's coalition is minimal.

Expiry uses the testnet ledger timestamp in seconds. Registration accepts an expiry strictly after the current timestamp and no farther than 30 days. Settlement rejects a commitment when `expires_at <= ledger_timestamp`; refund accepts when `ledger_timestamp >= expires_at`.

## Discovery

For `n ≤ 16`, feasible coalitions are found by enumerating every nonempty subset and evaluating the specification predicates directly. Unlock path search holds the target IDs fixed, enumerates compatible eligible additions (at most 16 candidates and 8 additions by default), keeps feasible subsets that have no feasible proper subset, and sorts them deterministically by added amount, distinct additional participants, count, then IDs. The search is exhaustive only within these explicit bounds. A deterministic LCG test-data generator creates 250 small scenarios. A separately written test oracle enumerates powersets and checks predicates inline instead of calling the implementation's evaluator.

## Contract invariants

- **Atomic settlement:** validation happens before transfer; token transfers and storage writes occur in one Soroban invocation. Soroban transaction rollback is relied on if any transfer fails. Unit tests deliberately fail a later transfer and verify no earlier transfer or status write remains. Successful 3- and 4-commitment settlements are also confirmed on testnet.
- **Conservation:** each registered positive amount is moved into the contract, then at most once to the fixed beneficiary or owner. No mint, burn, fee, or amount conversion exists in the contract.
- **Authorization:** owner `require_auth` precedes the escrow transfer. Settlement/refund transfer destinations come from stored fields, never caller arguments.
- **Condition checking:** every commitment ID is loaded from contract storage, checked as escrowed and unexpired, and its stored predicates are checked. Solver output is not accepted as a validity assertion.
- **Replay and duplicate prevention:** registration IDs persist after terminal status; coalition input rejects duplicate IDs; terminal status blocks replay.
- **Expiry/refund:** expiry blocks settlement; refund is available at or after expiry only while escrowed and can never target a successful settlement.
- **Resource bound:** at most 12 coalition IDs, with O(n²) duplicate checking. Testnet diagnostics measured successful coalitions of sizes 3 and 4; the judging service conservatively caps execution at four. Sizes 5–12 are not qualified.

## Known limits

- Each commitment stores one beneficiary; this is a group of fixed transfers, not an arbitrary payout program.
- All coalition members use one SAC contract and one group ID.
- No admission fee, hidden data, private conditions, arbitrary logical expressions, upgrade authority, or mainnet path.
- The discovery engine's `now` parameter in the demo is fixed for repeatability. Production UX must read testnet ledger time.
- Browser keys are not supported. A loopback-only Node service holds signing keys, registers owner-authorized SAC escrows, invokes settlement, and returns public evidence. Only Estuary is connected; the other scenarios remain visibly simulated.
- Persistent entry rent, extend/restore lifecycle, and coalition sizes above four require live qualification.
- A live testnet expiry/refund and recovery of an earlier short-expiry test commitment are documented in `evidence/testnet-refunds.md`.
