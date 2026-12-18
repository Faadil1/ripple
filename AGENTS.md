# Repository guidance

- Work only in the official `Faadil1/ripple` repository.
- Keep Stellar network configuration on testnet. Never add mainnet deployment or real-fund paths.
- Never commit private keys, seeds, credentials, or funded account secrets. Use ignored local state and provide safe examples only.
- Treat discovery results as untrusted proposals. Soroban contract checks are authoritative.
- Label synthetic participants and simulated results clearly; never present them as adoption or ledger evidence.
- Keep algorithms bounded, deterministic, and documented. Do not claim global optimality unless exhaustive search proves it within the declared bounds.
- Preserve commit history; do not force-push or rewrite commits.
- Run the documented checks when changing relevant code and record results in `evidence/`.
