# Phase 4 closeout evidence

This directory archives independent review material, consent verification, the Wasm provenance investigation, and the verified fresh Testnet deployment. The canonical qualified deployment is the Phase 4D-R contract below; earlier deployments remain historical evidence and were not modified.

## Canonical qualified Testnet deployment

- Contract: [`CDZGUFOP2MAL43PGCHGL3CV6R26LIXU7ONPBZQDHXHJ5GUM7HVY2BWJU`](https://stellar.expert/explorer/testnet/contract/CDZGUFOP2MAL43PGCHGL3CV6R26LIXU7ONPBZQDHXHJ5GUM7HVY2BWJU)
- Source: `d1b13e3678fa2609809ab5c6dbec4534695fa9b0`
- Wasm SHA-256: `bdbd5f2970e8dcb3f9aa3f9b6fd033a4bfee772e945a8728e55829815a65209c`
- Wasm size: 19,778 bytes
- The archived candidate Wasm and independently fetched on-chain Wasm are byte-identical. The historical Phase 4D deployment hash is `a37b827b28bdecd96714ae88f9d442080a6fba3ba124bfd3f2dbde3e0042a579`; see the binary permutation analysis in `provenance/wasm-provenance-investigation.md`.

## Archive map

- `reviews/phase4b-independent-review.md`: full imported Phase 4B independent review.
- `reviews/phase4c-review-response.md`: Phase 4D response documenting the original Phase 4C P1 consent finding and remediation.
- `reviews/phase4d-targeted-verification.md`: Phase 4D consent verification evidence, threat coverage, tests and original deployment outcomes.
- `reviews/phase4d-threat-model.md`: complete Phase 4D threat model.
- `provenance/wasm-provenance-investigation.md`: source and binary comparison, including the seven-function permutation.
- `provenance/phase4d-r-deployment-report.md`: fresh deployment, qualification, environment, commands and results.
- `provenance/build-deployment.json`: machine-readable source, build and deployment metadata.
- `provenance/transactions.json`: transaction hashes, outcomes, ledger numbers and explorer links.
- `phase4f/`: raw JSON for deployment, Path D, Path E+F, incompatible coalition, forged consent and refund qualification. All identities are synthetic public Testnet accounts; no secrets are included.
- `artifacts/`: candidate artifact, independent on-chain fetch, and historical Phase 4D deployment Wasm. `artifacts/SHA256SUMS` records their hashes.

## Phase 4C review source note

The full original Phase 4C review document was not present in the candidate repository, PR files, PR review submissions, or preserved local artifacts. This absence was already recorded in `reviews/phase4c-review-response.md` and `reviews/phase4d-targeted-verification.md`. The response, threat model, exact P1 finding, remediation mapping and verification results are archived here; this archive does not mislabel them as the missing original report. The separate full Phase 4B independent review is preserved above.

## Test results

On the exact reviewed source commit, rerun for closeout:

- `npm test`: 41 passed, 0 failed.
- `cargo test --manifest-path contract/Cargo.toml --locked` with Rust 1.100.1 and its `bin` on `PATH`: 42 passed, 0 failed; 0 doc tests. This resolves the prior rustdoc lookup issue.
- Testnet qualification: Path D and E+F succeeded; incompatible A+B+C+E failed with all four commitments still escrowed and the contract balance unchanged; changed-condition and retired-v1 signatures failed with state and balance unchanged; correct v2 consent settled; expiry refund succeeded.

See the raw qualification records and `provenance/transactions.json` for complete transaction identifiers and explorer links.

## Historical deployments and scope

- Phase 4A historical contract: `CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I`.
- Phase 4C historical contract: `CBNTUFDAZR2KJXE7Q4PNDZ7GI2GRPOLY6O2VECC5V6JRV6PLGV3KOJDS`.
- Prior Phase 4D historical contract: `CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`.
- Current canonical qualified contract: `CDZGUFOP2MAL43PGCHGL3CV6R26LIXU7ONPBZQDHXHJ5GUM7HVY2BWJU`.

No private keys, local state, authentication tokens, or real-fund/mainnet paths are included. Public deployment remains unavailable pending a wallet/authorization flow. Multi-asset support and interface redesign are outside Phase 4 closeout.
