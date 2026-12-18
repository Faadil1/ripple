# Ripple mechanism specification (Phase 4C, consent revised in Phase 4D)

Ripple settles sets of **interdependent commitments**. Each commitment is an escrowed promise by one owner to pay one beneficiary, conditional on other specific commitments (or recipient-specific funding) being settled in the same atomic transaction. Ripple's discovery engine searches for the combinations that make every condition true at once; the Soroban contract re-verifies the proposed combination on its own and settles it all-or-nothing.

The contract (`contract/src/lib.rs`) is authoritative. The TypeScript engine (`src/core/mechanism.ts`) mirrors every rule, in the same order, with the same error codes.

## 1. Objects

### Group

`create_group(creator, nonce, asset, participants, recipients) -> group_id`

- Requires `creator` authorisation.
- `group_id = sha256(XDR(("ripple_group_v1", creator, nonce)))`. Only the creator can create a given ID, so group IDs cannot be squatted.
- The policy is immutable once stored: one asset (Stellar Asset Contract), a list of **participants** (owners allowed to register) and a list of **recipients** (allowed beneficiaries and funding-requirement recipients). Both lists are non-empty, distinct, at most 16.
- The creator has no power over escrowed funds. There is no admin, upgrade or arbitrary-transfer function anywhere in the contract.

### Commitment

`register(owner, group, beneficiary, amount, expires_at, nonce, condition) -> id`

Binds owner, beneficiary, asset (the group's), amount, group, expiry, nonce and condition. Checks, in order: owner authorisation; group exists; owner is a participant; beneficiary is a recipient; `owner != beneficiary` (self-payment rejected); `0 < amount <= 2^63-1`; `now < expires_at <= now + 30 days` (ledger time); condition valid (§2); ID not already registered. Then the amount moves from the owner into escrow.

**Content-addressed ID.** `id = sha256(XDR(("ripple_commitment_v1", group, owner, beneficiary, asset, amount, expires_at, nonce)))`.

- *No squatting:* the ID includes the owner, and only the owner can register it. Anyone registering the same terms under another key gets a different ID.
- *No substitution:* changing any payment term changes the ID, so a reference to an ID is a reference to exact terms.
- *References to commitments not yet registered* are safe: the referencing party computes the ID from the intended terms off-chain; only that owner can ever make it exist, with exactly those terms.
- The condition is deliberately **not** part of the ID, so that commitments can reference each other in cycles. The condition is stored immutably with the commitment and every member's condition is re-checked at settlement. What a reference guarantees is that the referenced *payment* happens in the same settlement.

### Lifecycle

| State | Where | Meaning |
|---|---|---|
| hypothetical | engine only | Terms exist (ID computable); nobody has signed. |
| authorized | engine only | The owner has approved the terms for registration; nothing escrowed. |
| escrowed | chain | Registered; funds held by the contract. The only state `settle` accepts. |
| expired | derived | Escrowed (or pending) with `expires_at <= ledger time`. Cannot settle; refundable by anyone. |
| settled | chain, terminal | Paid to the beneficiary in a coalition settlement. |
| refunded | chain, terminal | Returned to the owner (withdrawal before expiry, or refund at/after expiry). |

Discovery may include hypothetical and authorized commitments in a *proposal*. Before execution each one must be registered (owner signature plus escrow). The contract never treats a proposal as authority.

## 2. Condition language

A condition is a non-empty list of nodes; the **last node is the root**. Interior nodes refer to earlier nodes by index, which makes the representation acyclic, bounded and cheap to validate.

| Node | Satisfied when |
|---|---|
| `Always` | always (unconditional commitment) |
| `Requires(id)` | the commitment `id` is a member of the same settlement |
| `Funding{recipient, asset, min_amount, measure}` | the recipient's funding from this settlement is `>= min_amount` |
| `All(children)` | every child is satisfied (AND) |
| `Any(children)` | at least one child is satisfied (OR) |

The language is **positive**: no negation. Heterogeneous dependencies in one coalition are normal: each member has its own condition.

**Dependency semantics.** `Requires(id)` is satisfied only when `id` is included in the same atomic settlement. Inclusion implies the referenced commitment is escrowed, unexpired, in the same group, and that its own condition holds, because every member is checked. Cycles (A requires B, B requires A) are therefore satisfiable exactly when the whole cycle is settled together.

**Funding semantics.** Only transfers in the same settlement count, and only those in `asset` whose beneficiary is `recipient`:

- `Gross`: sum of member amounts with `beneficiary == recipient` (and `owner != recipient`).
- `Net`: gross minus the sum of member amounts the recipient itself pays out to others (`owner == recipient`, `beneficiary != recipient`).

The two measures are distinct and named explicitly. Payments to other recipients never count. Self-routed payments cannot exist (registration rejects `owner == beneficiary`). `recipient` must be in the group's recipient set and `asset` must be the group asset. A general allowlist is not used as a substitute for the recipient-specific test.

**Roles removed.** Phase 4A's self-declared role bits are removed from the executable language. A dependency on "a medic" is expressed as `Requires(<that medic's commitment ID>)`, which only the medic's key can create. This proves that key signed, not that its holder has a real-world qualification. All parties in this repository are synthetic and labelled as such.

**Validation bounds** (registration rejects with `InvalidCondition` unless noted):

| Bound | Limit |
|---|---|
| nodes per condition | 1..16 |
| children per `All`/`Any` | 1..8, each index `< own index` |
| depth (leaf = 1) | <= 4 |
| `Requires` nodes | <= 8, never the commitment's own ID |
| `Funding` nodes | <= 4, `0 < min_amount <= 12 * (2^63-1)` |
| reachability | every non-root node must be a child of some node |
| funding asset / recipient | `MixedAsset` / `RecipientNotAllowed` |

## 3. Settlement

`settle(ids) -> total`

1. `ids` non-empty (`EmptyCoalition`), at most 12 (`TooManyCommitments`), strictly ascending by bytes (`DuplicateId` / `NonCanonicalCoalition`). The canonical form is the sorted list, so one coalition has exactly one representation.
2. For each ID in order: registered (`UnknownCommitment`), `Escrowed` (`WrongStatus`), `expires_at > ledger time` (`Expired`), same group (`MixedGroup`) and asset (`MixedAsset`) as the first; checked `i128` total.
3. Every member's condition evaluated against this exact set (`UnsatisfiedCondition`).
4. **Consent (condition-bound, v2).** The contract builds the consent terms from storage: for each member, in canonical ID order, the pair `(id, condition)` where `condition` is the member's registered `Vec<Node>`. Then

   ```
   digest = sha256(XDR(("ripple_settle_v2", contract, group, [(id_1, condition_1), …, (id_n, condition_n)])))
   ```

   Each distinct owner must authorise `settle` with argument `digest` (`require_auth_for_args`). Because the payment terms are bound through the content-addressed IDs and each condition is paired with the ID it is registered under, a signature covers exactly these payments under exactly these conditions. Signatures for one coalition, or for the same coalition under any other conditions, never authorise this one, so nobody can cherry-pick a subset or substitute conditional terms, and participants choose between alternative valid coalitions by which digest they sign. Soroban auth entries can be pre-signed independently, with a signature expiration ledger, and assembled later. The digest is never accepted from the caller.
5. All transfers to the stored beneficiaries, all statuses set to `Settled`, one `CoalitionSettled{group, digest, ids, total}` event. Any failure anywhere reverts everything (one Soroban invocation).

Conditions are checked before authorisation so that an incompatible coalition fails without consuming signature nonces. Both precede every transfer.

### Consent encoding

- **Canonical condition encoding.** A condition is encoded exactly as registered: the Soroban XDR of its `Vec<Node>`. Each node is a `contracttype` enum, i.e. `ScVec[Symbol(variant), value?]`: `Always` → `[Always]`; `Requires(id)` → `[Requires, Bytes(32)]`; `Funding(req)` → `[Funding, ScMap{asset, measure, min_amount, recipient}]` with keys in that sorted order, `measure` as `[Gross]` or `[Net]`, `min_amount` as `I128`; `All(children)` / `Any(children)` → `[All|Any, Vec<U32>]`. Registration validates structure (children precede their parent, the root is last, bounded size), and storage is immutable, so the encoding of a registered condition never changes. No normalisation is applied: two node lists with the same meaning but different structure give different digests, and owners consent to the exact list.
- **Binding.** Each condition is paired with its commitment ID inside the preimage, and pairs appear in canonical ID order, so swapping conditions between members, reordering members or omitting one changes the digest.
- **IDs stay payment-only.** `commitment_id` still hashes only `(group, owner, beneficiary, asset, amount, expires_at, nonce)`. Conditions are not hashed into IDs, so cyclic references remain expressible (A can reference D's ID before D exists, and D can reference A).
- **Versioning.** The domain tag `ripple_settle_v2` replaces `ripple_settle_v1` (IDs only). The contract has no code path that computes or accepts a v1 digest, so consent collected under v1 cannot authorise any settlement (`consent_under_the_retired_v1_digest_is_refused`, and the testnet transaction in `evidence/phase4d/`).
- **Helpers.** `consent_digest(group, members)` is a pure function of its arguments (for hypothetical members before registration). `settlement_digest(ids)` reads the registered conditions and returns the digest `settle` will require. TypeScript: `settlementDigest(contract, group, [{id, condition}])` in `src/core/ids.ts`.
- **Known-answer vectors.** `fixtures/kat-consent.json`, computed by an encoder written from the XDR definitions without the Stellar SDK (`src/core/independent-xdr.ts`) and reproduced by the contract and the SDK encoder.
- Threat model: [consent-integrity.md](consent-integrity.md).

`refund(id)`: before expiry only the owner may withdraw (owner auth); at or after expiry anyone may trigger it. Funds always return to the stored owner. Settled or refunded commitments are terminal.

**Escrow conservation.** Each amount enters escrow once at registration and leaves once: to the beneficiary at settlement or to the owner at refund. The contract has no fee, mint, burn or redirect path.

**Replay.** IDs persist after terminal status; duplicate registration fails; terminal statuses fail `settle` and `refund`.

**Storage.** Group and commitment entries are persistent; every write extends the entry and the instance TTL to the network maximum (clamped by the host), which exceeds the 30-day expiry bound.

## 4. Discovery

`discover(pool, targets, now)` (`src/core/mechanism.ts`):

- Candidates: pool entries not in `targets`, status hypothetical/authorized/escrowed, unexpired at `now` (ledger time on testnet), same group as the targets, structurally valid.
- Enumerates **every** subset of candidates whose union with the targets has at most 12 members (the contract limit) and keeps the **inclusion-minimal** feasible ones (removing any added commitment breaks some condition). Feasibility uses `verifyCoalition`, the mirror of `settle`.
- Bound: at most 16 candidates. Beyond that, discovery returns `bound_exceeded` instead of a partial answer. Within the bound the result is complete for the supplied pool; larger coalitions cannot settle anyway. It says nothing about commitments outside the pool.
- With no targets, it returns every inclusion-minimal feasible coalition.
- Output per proposal: the canonical coalition (exactly what `settle` receives), additions, pending additions, per-owner additional funding, receipts per recipient, required signers, and gross totals.

**Objective.** Proposals are listed by number of additions, then additional units, then IDs. This is an ordering, not a recommendation. "Additional units" are paid by the owners of the added commitments (the joiners), never by existing participants. Fewer additional units is not inherently better: in Hidden Cooperation the cheaper path pays the barge operator less. The participants decide by signing one coalition's digest.

All arithmetic is exact (`bigint` in TypeScript, checked `i128` in Rust).

## 5. Canonical scenario: Hidden Cooperation / 001

All parties are synthetic. One displayed unit is 100,000 stroops (0.01 XLM) on testnet.

| | Owner → Beneficiary | Units | Requires | Status | Rationale |
|---|---|---:|---|---|---|
| A | Residents' dock fund → Dock carpenter | 40 | B | existing | Pay to rebuild the dock only if timber delivery is booked. |
| B | Dock carpenter → Timber barge operator | 35 | C | existing | Book the barge only if it has reserved timber at the mill. |
| C | Timber barge operator → Lumber mill | 25 | D OR (E AND F) | existing | Reserve timber only if the return trip is paid. |
| D | Fish cannery → Timber barge operator | 10 | A | hypothetical | Pay for a full return load only if the dock is rebuilt. |
| E | Fish market → Timber barge operator | 4 | A | hypothetical | Half a return load, only if the dock is rebuilt. |
| F | Oyster farm → Timber barge operator | 5 | A | hypothetical | The other half load, only if the dock is rebuilt. |

Three beneficiaries (carpenter, barge operator, mill); the barge operator is both payer and payee; dependencies form the cycles A→B→C→D→A and A→B→C→(E,F)→A.

Discovery computes (not hard-coded; see `src/core/mechanism.test.ts`):

| Path | Adds | Additional | Existing unlocked | Total executable | Barge receives |
|---|---|---:|---:|---:|---:|
| 1 | D | 10 (cannery) | 100 | 110 | 45 |
| 2 | E + F | 9 (market 4, oyster 5) | 100 | 109 | 44 |

E alone or F alone fails (`UnsatisfiedCondition` at C). Removing D leaves only path 2; removing E or F leaves only path 1; removing D and F leaves none; changing C's condition or amending D's amount (which changes D's ID) recomputes the paths. "Existing unlocked" is gross commitment value that becomes executable, not profit or value created.
