# Stellar Testnet expiry and refund evidence

Network: Stellar Testnet only. These are synthetic owners and test XLM. The contract has no admin refund path; after ledger expiry it returns escrow only to the registered owner.

## Normal expiry demonstration

- Commitment ID: `2914a3595c1f3131010995e065694193b21dc9e438ff5ca8c3e18b4a0846da21` (100,000 stroops; 0.01 XLM).
- Registration transaction: `12d09692fda6377f07f1004a4cf87bcbabf9d5580ad957d0b7f5f61e32aee081`.
- The tool waited until Horizon's newest closed ledger timestamp exceeded the stored expiry, then submitted refund.
- Refund transaction: [7bdf9a3eecdd25de8f095b6baef8b3e387281ffbcd771fd1f13aff85ae070eaf](https://stellar.expert/explorer/testnet/tx/7bdf9a3eecdd25de8f095b6baef8b3e387281ffbcd771fd1f13aff85ae070eaf), ledger 6,311,590, status SUCCESS.
- Owner safety synthetic: `GCFATH4K63MLGJEHPBTYVCA3LUPSXVNIUGYRV7WXUVLRAXRD4DGXQZUQ`.
- Owner balance: 99,999,500,000 stroops before registration, 99,999,400,000 while escrowed, then 99,999,500,000 after refund.
- Contract balance: 100,000 stroops before, 200,000 while both the short-expiry and intended test commitment were escrowed, then 100,000 after this refund.
- Event: `CommitmentRefunded` with the expected commitment ID, owner address, and amount `100000`.
- The first attempt to refund before ledger expiry was rejected with contract error 9 (`NotExpired`). No refund transfer occurred.

## Recovery of the short-expiry attempt

- Commitment ID: `11aae35e8450f587b6b63480c438dbc1a1e925653149da7248eecf35c81823e6`, registered at ledger 6,311,566 with amount 100,000 stroops. Its expiry was `1797581502`; a public contract registration event identifies the same synthetic safety owner.
- Recovery transaction: [698a696dd184cfbd1780861ce7c214f9ab3e03bae105c209ee18ba1de06d5d30](https://stellar.expert/explorer/testnet/tx/698a696dd184cfbd1780861ce7c214f9ab3e03bae105c209ee18ba1de06d5d30), ledger 6,311,643, status SUCCESS.
- Owner balance: 99,999,500,000 stroops before recovery and 99,999,600,000 after; contract balance 100,000 before and 0 after.
- Event: `CommitmentRefunded` for the correct ID and owner, amount `100000`.

The testnet private state and full JSON receipts remain in ignored `.local-state/`. The values above are public transaction evidence; no signing key is included.
