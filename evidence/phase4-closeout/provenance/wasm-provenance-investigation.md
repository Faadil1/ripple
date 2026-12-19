# Phase 4D-R Wasm provenance investigation

Reviewed candidate: `d1b13e3678fa2609809ab5c6dbec4534695fa9b0`
Deployment build commit: `d08818e33c2c0c737ccffa75f328b9d12f476746`

## Preserved artifacts

- Testnet Wasm fetched read-only from contract `CDOT6YLJC6QG6TJRYYO3KAWOSV44W2QZNNTMWT6VJZK2KJWODSCNAGM7`: `/private/tmp/ripple-phase4d-deployed.wasm`, 19,778 bytes, SHA-256 `a37b827b28bdecd96714ae88f9d442080a6fba3ba124bfd3f2dbde3e0042a579`.
- Candidate Wasm from a clean d1 worktree: `/private/tmp/ripple-prov-wasm-d1/ripple_escrow.wasm`, 19,778 bytes, SHA-256 `bdbd5f2970e8dcb3f9aa3f9b6fd033a4bfee772e945a8728e55829815a65209c`.
- d088 clean-worktree build: `/private/tmp/ripple-prov-wasm-d088/ripple_escrow.wasm`, same size and bdbd hash.
- Prior archive and separate clean-target rebuilds of d1 also hash to bdbd.

## Source comparison

A full Git comparison found no differences in `contract/`, `rust-toolchain.toml`, `.cargo/`, root Cargo files, or Cargo workspace inputs between d088 and d1. Blob IDs for `contract/Cargo.toml`, `contract/Cargo.lock`, `rust-toolchain.toml`, and `contract/src/lib.rs` are identical at both commits. No root workspace Cargo manifest, repository Cargo config, or `contract/build.rs` exists. The intervening changed files are docs, evidence, UI copy/style, and `tools/testnet.ts`.

Build profile in `contract/Cargo.toml`: `opt-level = "z"`, overflow checks on, LTO on, one codegen unit, symbols stripped. The release build uses soroban-sdk 30.0.0; `testutils` is dev-only. Both commits pin Rust 1.100.1 and the `wasm32v1-none` target.

## Environment and reproduction

Local environment: macOS 27.3, ARM64; rustc 1.100.1, commit `20ddd01716a87c0fcf06ae4752d85a4abc15bcdf`, LLVM 23.1.5; Cargo 1.100.1, commit `3acc79c0c841844675bc53a605922dbfc441e750`; Stellar CLI 30.1.0, commit `91ab0ef30cfe5c01264433970f496d54fac70b7a`; Soroban SDK `30.0.0#414dd7dd95e6798db7d23899f94187017e41077d`. The toolchain includes wasm-flavor LLD 23.1.5. Standalone `wasm-opt`/`wasm-ld` are absent; the pinned Stellar CLI performs contract optimization. No Cargo config or ambient RUSTFLAGS were present. The CLI build set `CARGO_BUILD_RUSTFLAGS=--remap-path-prefix=/Users/faadilboussari/.cargo/registry/src=`, `SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1`, and `STELLAR_CLI_VERSION=30.1.0`.

Exact clean-worktree command used for each commit (with matching toolchain PATH and isolated CLI config):

```sh
stellar contract build --manifest-path contract/Cargo.toml --locked --out-dir /private/tmp/ripple-prov-wasm-<commit> --config-dir /private/tmp/ripple-phase4d-stellar-config
shasum -a 256 /private/tmp/ripple-prov-wasm-<commit>/ripple_escrow.wasm
```

Both d088 and d1 builds reproducibly yield bdbd. The full d1 contract suite passed after adding the pinned toolchain's `bin` to PATH (42 tests; 0 doc-tests). Previous Phase 4D run had 41/41 TypeScript tests pass.

The deployed Wasm metadata records rustc 1.100.1, soroban-sdk 30.0.0, and Stellar CLI 30.1.0 with the same SDK and CLI commit identifiers, but does not record the original OS/architecture, rustc commit, Cargo version, linker, or optimizer details. No Docker, Podman, Colima, QEMU, or managed Linux build surface is available here, so a Linux reproduction was not possible.

## Binary comparison

Only Wasm sections 3 (function type indices) and 10 (code) differ. Type, import, table, memory, global, export, data, and metadata/spec sections are byte-identical. All modules have 34 imports and 64 defined functions.

The difference is a permutation of seven internal function bodies, with direct-call indices rewritten. Mapping deployed defined-function indices to the d088/d1 local build is: 34→39, 35→40, 36→34, 37→35, 38→36, 39→37, 40→38; other indices stay fixed. Disassembly with wasmparser found all 64 function bodies match after this mapping and direct-call remapping; there are no residual instruction mismatches. Exports and contract spec are unchanged.

Thus the discrepancy is an internal code/function ordering difference, not a source delta or changed contract behavior. The exact historical build input that selected that order cannot be isolated because deployment build environment details were not recorded. Host/compiler/linker/optimizer ordering is the remaining plausible build-provenance category, not a demonstrated single knob.

## Remaining action

The candidate now has a pinned local reproducible build hash, but it does not byte-match the currently deployed Wasm. A fresh isolated Testnet deployment from the independently reviewed bdbd artifact is required to establish source-to-deployment byte provenance. After separate authorization, deploy to a fresh contract ID, fetch it back read-only, verify the a37→bdbd discrepancy is gone for that new deployment, and rerun only the wrong-condition, retired-v1, and correct-v2 consent qualification against fresh synthetic commitments.

No deployment, Testnet state change, PR edit, merge, or shared-repository modification was made during this investigation.
