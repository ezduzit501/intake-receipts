# AGENTS.md: Intake SLA

Commands for judges and coding agents. Environment variables: none required. Never add secrets, seed phrases or private keys to this repo.

```bash
cargo test                      # 29 contract tests
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
sha256sum -c artifacts/SHA256SUMS
npm test                        # simulation tests (node --test)
npm start                       # dashboard at http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own testnet copy
```

Rebuild both wasm files with the Stellar CLI (soroban-sdk 30 requires it):

```bash
cargo install --locked stellar-cli@30.1.0 --no-default-features
./scripts/build-wasm.sh
```

Facts:

- Contract source: `contracts/intake-sla/src/lib.rs`. Tests: `contracts/intake-sla/src/test.rs`.
- New contract `intake-sla` contract ID: `CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4` (https://stellar.expert/explorer/testnet/contract/CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4). Deploy transaction: `2aa86368b7ce491b0a6ff8345f7c8ad62c4091d2a217435297c07c4d6d0e5705`. All 25 transactions are in `deployments/testnet.json`.
- `proofs/v1-2026-12-25.json` is the earlier v1 classic ManageData transaction, made by the earlier version of this repo. It is not this contract.
- All demo data is fictional. Not legal advice. Testnet only.
