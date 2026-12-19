# Ripple Phase 4D-R verified artifact redeployment

## Result

**PROVENANCE_RECONCILED_ACCEPT_FOR_MERGE** for source commit `d1b13e3678fa2609809ab5c6dbec4534695fa9b0`, subject to the public deployment limitation below. No merge was performed. No source or build input was changed, and the official workspace was not edited.

The testnet deployment used the frozen reviewed candidate artifact, not an implicit rebuild. Contract: `CDZGUFOP2MAL43PGCHGL3CV6R26LIXU7ONPBZQDHXHJ5GUM7HVY2BWJU`.

## Artifact chain

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Frozen candidate Wasm, uploaded | 19,778 | `bdbd5f2970e8dcb3f9aa3f9b6fd033a4bfee772e945a8728e55829815a65209c` |
| Wasm fetched independently from new testnet contract | 19,778 | `bdbd5f2970e8dcb3f9aa3f9b6fd033a4bfee772e945a8728e55829815a65209c` |
| Prior Phase 4D deployed Wasm | 19,778 | `a37b827b28bdecd96714ae88f9d442080a6fba3ba124bfd3f2dbde3e0042a579` |

`cmp` returned 0 for the frozen and fetched artifacts. Preserved paths are `/private/tmp/ripple-phase4d-r-frozen.wasm`, `/private/tmp/ripple-phase4d-r-onchain.wasm`, and `/private/tmp/ripple-phase4d-deployed.wasm` (prior deployment). The frozen file was made read-only. Its SHA-256 and size were checked immediately before the upload command.

## Source comparison and binary investigation

Compared deployment build commit `d08818e33c2c0c737ccffa75f328b9d12f476746` against reviewed candidate `d1b13e3678fa2609809ab5c6dbec4534695fa9b0`. Contract source and build inputs were unchanged: no differences in `contract/`, Rust toolchain pin, `.cargo/`, root Cargo inputs, or workspace Cargo configuration. The contract manifest, lockfile, toolchain file and Rust source have identical Git blob IDs. No root Cargo workspace manifest, repo Cargo config or `contract/build.rs` exists. Changes between the commits are docs/evidence, UI and testnet tooling.

Both commits were built from separate clean worktrees with the same pinned local environment and command; both yield the `bdbd…209c` hash. The historical deployed `a37b…a579` and local reproducible `bdbd…209c` modules have the same 19,778-byte size. Wasm sections 3 (function type indices) and 10 (code) differ; type, import, table, memory, global, export, data and metadata/spec sections match. Each has 34 imports and 64 defined functions. Disassembly comparison shows a seven-function body permutation with direct-call indices remapped:

```text
deployed -> local: 34->39, 35->40, 36->34, 37->35, 38->36, 39->37, 40->38
all other defined function indices remain fixed
```

All 64 function bodies match after this index mapping and call remapping; no residual instruction mismatches were found. Thus there is no source delta or behavior discrepancy evidenced by the binary comparison. The original deployment environment was not recorded well enough to identify the single historical toolchain/environment setting that selected the alternate ordering. The fresh deployment now establishes byte provenance for the independently reproduced candidate.

The earlier investigation and analysis are preserved at `/private/tmp/ripple-phase4d-provenance-report.md`.

## Build and deployment provenance

- Source: `d1b13e3678fa2609809ab5c6dbec4534695fa9b0`.
- OS/architecture: macOS 27.3, ARM64.
- Rust: `rustc 1.100.1`, commit `20ddd01716a87c0fcf06ae4752d85a4abc15bcdf`; LLVM 23.1.5.
- Cargo: 1.100.1, commit `3acc79c0c841844675bc53a605922dbfc441e750`.
- Stellar CLI / optimizer: 30.1.0, commit `91ab0ef30cfe5c01264433970f496d54fac70b7a`; optimizer is integrated in the CLI. No standalone `wasm-opt` or `wasm-ld` was installed. The toolchain linker is wasm-flavor LLD 23.1.5.
- Soroban SDK: 30.0.0, commit `414dd7dd95e6798db7d23899f94187017e41077d`.
- Target: `wasm32v1-none`; release profile: `opt-level=z`, overflow checks on, LTO on, one codegen unit, symbols stripped.
- `contract/Cargo.lock` SHA-256: `2167e662ac86a34f284e8b22bfc89a662c09ef93fa6db57c0d6f2ff6558681f1`.
- No ambient RUSTFLAGS or repository Cargo config. Stellar CLI build used `CARGO_BUILD_RUSTFLAGS=--remap-path-prefix=/Users/faadilboussari/.cargo/registry/src=`, `SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1`, and `STELLAR_CLI_VERSION=30.1.0`.
- Reproduction command, run separately from clean checkouts of each commit with the pinned toolchain on `PATH` and isolated CLI config:

```sh
stellar contract build --manifest-path contract/Cargo.toml --locked \
  --out-dir /private/tmp/ripple-prov-wasm-<commit> \
  --config-dir /private/tmp/ripple-phase4d-stellar-config
shasum -a 256 /private/tmp/ripple-prov-wasm-<commit>/ripple_escrow.wasm
```

- Frozen artifact deployment command, run in the isolated candidate worktree; `RIPPLE_WASM` disables the script's implicit build:

```sh
RIPPLE_PHASE=phase4f RIPPLE_WASM=/private/tmp/ripple-phase4d-r-frozen.wasm \
  node --import tsx tools/testnet.ts setup
```

- Upload transaction `55b0e400411ee566e0667bbe101c5af59284dbe207a562de6a3678438f6042f3`, Horizon confirmed successful in ledger 6328558.
- Deploy transaction `18f05c2c709b3f7db872edd607fc151d57d4082af7d05eaddd7315561fc472d9`, Horizon confirmed successful in ledger 6328559.
- Network: Stellar Testnet (`Test SDF Network ; September 2015`). Fresh identities were Friendbot-funded synthetic accounts. No real funds or mainnet were used.
- Deployment record: `/private/tmp/ripple-prov-d1/evidence/phase4f/deployment.json`. It records artifact hash/size, contract ID, public synthetic account IDs and both transaction hashes; no secret keys are published.

## Targeted testnet qualification

Command: `RIPPLE_PHASE=phase4f node --import tsx tools/testnet.ts qualify`, from the isolated candidate worktree. Detailed JSON snapshots (hashes, states, balances, events and result data) are in `/private/tmp/ripple-prov-d1/evidence/phase4f/`.

| Qualification | Transaction | Horizon result / ledger | Outcome |
| --- | --- | --- | --- |
| Path D | `8385cc5a0e999b7ad187f76b999ceb42cb67381d95b9c09ac5696427755ebeec` | success / 6328694 | `coalition_settled`, total 11,000,000 stroops; escrow 11,000,000 → 0 |
| Path E+F | `aae029ea1a998de5040a7996082efde36ff484370b09ee5c8caf91663b818c12` | success / 6328703 | `coalition_settled`, total 10,900,000 stroops; escrow 10,900,000 → 0 |
| Incompatible A+B+C+E | `6ac17c3c1af6d89982f4ddad435ca3060187823f3360d3ac5fbfa82acf6f43c7` | failed / 6328710 | Contract error 13; all four commitments remain Escrowed; contract balance 10,400,000 before and after |
| Wrong-condition signatures | `c4ea226eae1552ab6db559ccda61c2e2c9ae50c1a395e5ee0592a8a4ae3548f9` | failed / 6328720 | `Error(Auth, scecInvalidAction)`; no balance change; A–D remain Escrowed |
| Retired v1 digest | `ae601730d5c259270852fabbc1b2095c106451128a4d52f1170b90d1b061ef9f` | failed / 6328721 | `Error(Auth, scecInvalidAction)`; no balance change; A–D remain Escrowed |
| Correct v2 digest | `f249871ecea0fcccbe5f392574b9c72eb3b6089b565bbdebcd74415204ee12c4` | success / 6328722 | correct digest equals contract view; A–D Settled; escrow 11,000,000 → 0 |
| Expiry refund | `f6f249fd7e49cd6599f45b77c4dba4b13ccaf51838b79a05dfb1b63b301eb269` | success / 6328736 | state Refunded; 1,000,000 stroops returned; `commitment_refunded` event emitted |

For the two invalid consent cases, the signed wrong-condition and v1 digests differ from the registered v2 digest. The test record snapshots show unchanged account and contract balances after both failures. The incompatible coalition likewise leaves its members escrowed with contract balance unchanged. The early non-owner refund attempt was rejected during authorization before submission; the post-expiry owner refund succeeded.

Horizon independently confirmed all nine deployment and settlement transaction outcomes. Transaction outcomes and ledgers above are from Horizon; event payloads and before/after state and balance snapshots are from the testnet qualification evidence JSON.

## Local tests

- TypeScript: `npm test` — 41 passed, 0 failed.
- Soroban contract: `PATH=/Users/faadilboussari/.rustup/toolchains/1.100.1-aarch64-apple-darwin/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin RUSTC=/Users/faadilboussari/.rustup/toolchains/1.100.1-aarch64-apple-darwin/bin/rustc cargo test --manifest-path contract/Cargo.toml --locked` — 42 passed, 0 failed; rustdoc resolved through the pinned toolchain PATH; doc tests 0.

## Preservation and limitation

The existing Phase 4A, 4C and 4D deployments were not modified. This fresh Phase 4D-R contract is an additional isolated Testnet deployment. The previously noted public deployment limitation remains: public third-party deployment is unavailable until the required wallet/authorization flow exists. This does not invalidate the corrected consent mechanism or this verified artifact-to-testnet byte provenance. No source changes, PR edits, merge, or mainnet action were made.
