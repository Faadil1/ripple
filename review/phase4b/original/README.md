# Ripple Phase 4B review tests (not part of the repo)

Reviewed commit: 7ebf5ced7a1f4129570b8c27991e6527af7c699d

- `oracle.test.ts`: 12 tests (O-1..O-12). Place at `../../faadil1/ripple/src` relative path or adjust the import, then
  `node --import tsx --test oracle.test.ts` from the repo root.
- `adversarial.rs`: 7 tests (R-01..R-07). Append to `contract/src/lib.rs` in a scratch copy and run
  `cargo test --locked review_adversarial -- --nocapture`. The scratch copy changed `#![no_std]` to
  `#![cfg_attr(not(test), no_std)]` so tests can use `std::vec::Vec` and `println!`.
  R-01 and R-02 currently PASS, which demonstrates the defects; after a fix they should be inverted to expect rejection.
