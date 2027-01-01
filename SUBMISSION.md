# Intake SLA: DoraHacks submission text

Build 57484 ("Intake Receipts"), Stellar Hacks: Full Orbit. Paste-ready.

## Name

Intake SLA

## Tagline

Proof every lead got a callback.

## Short description

An on-chain speed-to-lead scorecard for small law firms. Each inquiry is stamped with the ledger time when it is logged, the first response is measured on the same clock, and ignored leads can be flagged by anyone. Only a salted hash of each lead goes on chain.

## Who it is for

Small law firm owners who pay for ads, answering services or intake staff, and the vendors who want to prove the response times they promise.

## Problem

People looking for a lawyer often contact more than one firm, and slow callbacks lose cases. Firms pay vendors to answer leads, but the response time report usually comes from the vendor being judged, in a file anyone can edit. Nobody can prove how fast leads were really answered.

## Solution

A Soroban contract that keeps a tamper-evident response-time record:

- The firm registers with an SLA target in seconds and adds staff keys (a person or a phone system).
- `log_lead` takes a salted SHA-256 of the firm's own record and a source (Call, Web, Text, Referral). The contract sets `received_at` from the ledger. It can not be backdated. Duplicates are rejected.
- `respond` records the first response only and computes `response_seconds` and `within_sla`.
- `mark_overdue` can be called by anyone once a waiting lead is past its target, so ignoring a lead still counts as a breach.
- `book` and `close` (Retained, NotAFit, Lost) complete the pipeline.
- `scorecard` returns SLA % in basis points, average, fastest and slowest response, bookings and outcomes, all kept up to date on every event.

## How Stellar is used

Soroban contract in Rust (soroban-sdk 30.1.0): typed errors, typed structs and enums, events on every state change, `require_auth` on the owner and on the named staff key, persistent storage with TTL extension, checked math. The ledger timestamp is the only clock. The dashboard reads the contract over Soroban RPC with `@stellar/stellar-sdk` 16.4 (read-only simulation, no wallet). The deploy script uses friendbot-funded throwaway testnet accounts.

## Proof

- `intake-sla` contract ID: `CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4` (https://stellar.expert/explorer/testnet/contract/CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4). Deploy transaction: `2aa86368b7ce491b0a6ff8345f7c8ad62c4091d2a217435297c07c4d6d0e5705`. All 25 transactions are in `deployments/testnet.json`.
- Wasm: `artifacts/intake_sla.wasm` (soroban-sdk 30.1.0, SHA-256 515e3ffd781f4a2587521048a35ee0dfe52583c1b1cf3cfe9d6f6fb76d97bbaf) and `artifacts/intake_sla.sdk27.wasm` (same source, soroban-sdk 27.0.6, SHA-256 28ee5a43e757611835ea52c5e250b3fdb7a9eac8f8d65f528ff1c687631f1603). The deploy script picks the one the network protocol supports.
- After `node scripts/deploy-and-seed.mjs` runs, every tx hash with its stellar.expert link is in `deployments/testnet.json`.
- Earlier v1 proof, made by the earlier version of this repo (classic ManageData transaction, not this contract): https://stellar.expert/explorer/testnet/tx/cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7 , recorded in `proofs/v1-2026-12-25.json`.

## How to run

```bash
cargo test
npm test
npm start            # http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own testnet copy
```

Environment variables: none required.

## Honest scope

Real: the contract, 29 contract tests, both committed wasm builds, the deploy script, the dashboard and its simulation tests, CI, and the testnet deployment of intake-sla. Simulated: the demo data on chain is fictional; without a network the dashboard falls back to a labeled simulation. All firms, leads and people are fictional. Not done: phone system or CRM integration, wallet signing in the dashboard, mainnet. No users, customers or partners are claimed. The contract proves when a lead was logged and answered on chain, not that a call happened in real life. Not legal advice.

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.
