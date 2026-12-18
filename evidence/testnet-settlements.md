# Stellar Testnet settlement evidence (Phase 4A, historical)

> Historical record for the Phase 4A contract `CAAHSPF5…DQV3I`, preserved unchanged except for the stroops-to-XLM corrections marked below. Phase 4C evidence is in [phase4c/](phase4c/README.md).

Network: Stellar Testnet only. All participants below are generated synthetic identities; no external participant took part. The asset is native XLM represented by its Stellar Asset Contract (SAC). Ripple's displayed `unit` is 100,000 stroops (0.01 XLM).

Contract: `CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I`

Native XLM SAC: `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

The repo-managed setup uploaded optimized contract Wasm (10,285 bytes; SHA-256 `0797e91a60aa3ef7e7760451174a41601a72a3300f261d5c76da18150bfa5f0e`) in transaction `be9dde663c36299463b20ce03774c3044a55e6fe7448a3b20da9caa3e010dedf` and deployed the contract in transaction `b29d18c3a3e033198f3e355762af4673f3072e9b31763878fe0ac479c27c1402`.

## Path B: two extra commitments, lower added cost

- Scenario: Estuary Dock; two blocked target commitments, Residents 60 units and Makers 40 units; target requires 109 units and the steward role.
- Added commitments: Safety crew 4 units and Inspector 5 units. Four IDs were submitted together; total escrow settled was 1.09 XLM (10,900,000 stroops), of which 0.09 XLM (900,000 stroops) was the added amount. *(Corrected in Phase 4C: the original text said 10.9 XLM and 1.0 XLM / 1,000,000 stroops.)*
- Registration tx hashes: `1379f4b49107192043c7739a52bbb2312964457a12a8647cc2a334117bd5c5e9`, `3baf4a22fd94430574e500ac3c549bfe9700f6023dece41cc8542b8dc105b775`, `c354603e897190b20df497d6b60409adecc24fc3650282bc29edc83ca4680dab`, `ec82713456faf6ffa73e3d03b8569ec4d646d707e3c57c05fdf1d98e1d0f494f`.
- Settlement tx: [3ff5ad5a2212a2d9dcb7daf0b147878db84f9022004f97d57d1c10778ca1ed2b](https://stellar.expert/explorer/testnet/tx/3ff5ad5a2212a2d9dcb7daf0b147878db84f9022004f97d57d1c10778ca1ed2b), ledger 6,311,504, status SUCCESS.
- Pre-settlement balances (stroops): Residents 99,994,000,000; Makers 99,996,000,000; Safety 99,999,600,000; Inspector 99,999,500,000; beneficiary 100,000,000,000; escrow contract 10,900,000.
- Post-settlement balances (stroops): Residents 99,994,000,000; Makers 99,996,000,000; Safety 99,999,600,000; Inspector 99,999,500,000; beneficiary 100,010,900,000; escrow contract 0.
- Contract event: `coalition_settled`, four commitment IDs, total `10900000` stroops. The initial local event decoder missed this event because it stringified the SDK's XDR ContractId incorrectly. Stellar RPC `getTransaction` for the hash above independently shows the event in `events.contractEventsXdr` and a successful `settle` return value of `10900000`.
- Local public evidence file (keys excluded): `.local-state/settlement-0.json` (ignored; not committed).

## Path A: one extra commitment, one fewer participant

- Added commitment: Steward 10 units. Three IDs were submitted together; total escrow settled was 1.1 XLM (11,000,000 stroops), of which 0.1 XLM (1,000,000 stroops) was the added amount. *(Corrected in Phase 4C: the original text said 11.0 XLM.)*
- Registration tx hashes: `7e3e71dd93278a96b503e817aa0b9b6d4e165e677802a6d61e1c8ee6f48489d7`, `fe3d4e05cf072c1f8deb984d97b32fef9f50967ea7198cb8c989720f5f32081e`, `4268bf6e66ddce38dc2ffd72fa10779c06f849332efef6a4a2b20a7291c5c3bf`.
- Settlement tx: [e438e1b7dc1966616751d693ced80c374b0f9c41440cdec666fec766b9c7d9e3](https://stellar.expert/explorer/testnet/tx/e438e1b7dc1966616751d693ced80c374b0f9c41440cdec666fec766b9c7d9e3), ledger 6,311,531, status SUCCESS.
- Pre-settlement balances (stroops): Residents 99,988,000,000; Makers 99,992,000,000; Steward 99,999,000,000; beneficiary 100,010,900,000; escrow contract 11,000,000.
- Post-settlement balances (stroops): Residents 99,988,000,000; Makers 99,992,000,000; Steward 99,999,000,000; beneficiary 100,021,900,000; escrow contract 0.
- Contract event decoded from the successful transaction: `CoalitionSettled`, group `c5333ebb0e34809cfb7f97b2d40e639614a9783b26cb4a04ebaccd3a7df3ccd2`, IDs `aaac5791cb28b5c0c28af169730e478b57e0c7a9aa29b74d892d10c295dfc4d1`, `588650f5d4d7ca823c89729ff8e597c8b7f9e1c0dc0097f7b368034a29cd0539`, `dd78a1ea12119ff36a509adabfe46f0d9217f17f17eccc1329ee4471ea55e2c0`, total `11000000` stroops.
- Local public evidence file (keys excluded): `.local-state/settlement-1.json` (ignored; not committed).

## Soroban resource measurements

The measurements below come from the confirmed transactions' diagnostic `core_metrics` events returned by the Stellar Testnet RPC `getTransaction` method. Values are transaction totals, including all contract validation and four/three SAC transfers.

| Coalition size | Transaction | CPU instructions | Memory bytes | Invoke time (ns) |
|---:|---|---:|---:|---:|
| 3 commitments | Path A | 1,758,858 | 1,338,444 | 991,651 |
| 4 commitments | Path B | 2,178,221 | 1,372,119 | 1,269,954 |

The judging service should cap executable coalitions at four commitments until larger successful cases are measured. The contract's hard rejection boundary is 12 IDs, but 5–12 are not resource-qualified. These two points do not establish scaling beyond the observed interval or prove spare capacity under every network configuration.
