# Intake Receipts submission copy

Status: Submitted. DoraHacks build 57484

## Name

Intake Receipts

## Tagline

Proof every lead got a callback.

## Short description

Intake Receipts anchors a hash of the call, callback, and consultation record so an owner can prove follow-up happened without putting client details on chain.

## Problem

Missed calls and slow callbacks leak cases and jobs. Owners often cannot prove whether follow-up happened, or when.

## Solution

Intake Receipts anchors a hash of the call, callback, and consultation record so an owner can prove follow-up happened without putting client details on chain. Categories: missed-call, callback, consultation-booked.

## How Stellar is used

The private record stays off chain. The app hashes subject ID, category, timestamp, and record text with SHA-256 (`src/receipt.js`), then anchors only that hash on Stellar testnet with a ManageData entry named `intake_receipt` and a hash memo (`src/demo-testnet.js`). A verifier recomputes the hash from the record the owner chooses to reveal. No personal data or document text is stored on chain. There is no Soroban contract in this build, and none is claimed.

## Proof

- Network: Stellar testnet
- Category: `missed-call`
- Issued at: `2026-12-29T14:13:36.840Z`
- Receipt hash: `4030413021b5b88c2913b6fc5fda5819f9413099b0f8c6cfe7f4dda137783f92`
- Issuer: `GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U` (https://stellar.expert/explorer/testnet/account/GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U)
- Transaction: `cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7` (https://stellar.expert/explorer/testnet/tx/cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7)

## Judge quickstart

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

Create a receipt hash on the page, paste it into the verify box, change one character in the record, and create again to see the mismatch. Then open the transaction link above. Note: `npm run demo` anchors a fresh hash from a new Friendbot-funded testnet account and overwrites `proof.json`, so verify the committed proof first.

## 60 second video script

0:00 to 0:10. "Proof every lead got a callback. Missed calls and slow callbacks leak cases and jobs. Owners often cannot prove whether follow-up happened, or when."
0:10 to 0:30. Show the page. Create a receipt hash. Point out the record text never leaves the browser in this step.
0:30 to 0:45. Paste the hash into the verify box, change one character, create again, show the no match verdict.
0:45 to 0:60. Open the Stellar Expert transaction. Show the hash memo and the `intake_receipt` entry. Close with the honest scope line below.

## Honest scope

Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, telephony integration, and mainnet deployment are not claimed.

## Still needed before submitting or updating

- Public repo URL pasted into the submission form (no repo URL is recorded in this folder).
- Live demo URL, or a clear note that judges run it locally with the quickstart above.
- 60 second video recorded from the script above.
- Logo from `public/logo.png` where present.
