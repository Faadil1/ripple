# Phase 4B independent review (imported record)

This directory preserves the Phase 4B independent review of baseline commit
`7ebf5ced7a1f4129570b8c27991e6527af7c699d` and its test files exactly as
delivered. The verdict was `RETURN_FOR_CORE_MECHANISM_REVISION`; the review was
accepted and Phase 4C revises the core mechanism in response.

- `Ripple-Phase-4B-independent-review.md`: the review report.
- `original/oracle.test.ts`: oracle tests O-1..O-12, written against the
  baseline TypeScript API (`funding` / `roles` thresholds).
- `original/adversarial.rs`: contract tests R-01..R-07, written against the
  baseline contract API. R-01 and R-02 passing demonstrated the S-1 and S-2
  defects.
- `original/README.md`: the reviewer's run instructions.

The originals are kept unmodified for traceability. They target APIs that
Phase 4C removed, so they only compile against the baseline commit. The ported,
running versions are:

- `contract/src/phase4b_regression.rs`: R-01..R-07 against the revised
  contract, with R-01, R-02 and R-03 inverted so the attacks must be rejected.
- `src/phase4b-oracle.test.ts`: O-1..O-12 restated against the revised engine.

To reproduce the original findings, check out the baseline commit and follow
`original/README.md`.
