# Intake Receipts

**Proof every lead got a callback.**

DoraHacks build 57484. Stellar testnet proof of concept, built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures.

Built for law firms and home service owners.

## The problem

Missed calls and slow callbacks leak cases and jobs. Owners often cannot prove whether follow-up happened, or when.

## The build

Intake Receipts anchors a hash of the call, callback, and consultation record so an owner can prove follow-up happened without putting client details on chain.

Categories: missed-call, callback, consultation-booked.

## Judge quickstart (about a minute)

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

1. On the page, click **Create receipt hash**.
2. Paste that hash into the verify box, change one character in the record text, and create again. The verdict flips to no match. That is the tamper check.
3. Open the transaction link below and confirm the hash memo and the `intake_receipt` ManageData entry on Stellar testnet.

Verify the committed proof first. `npm run demo` creates a fresh Friendbot-funded testnet account, anchors a new hash, and **overwrites `proof.json`**. Run it last, or copy `proof.json` first.

## Stellar testnet proof

Source: `proof.json` in this repo.

| Field | Value |
|---|---|
| Network | Stellar testnet |
| Category | `missed-call` |
| Issued at | `2026-12-29T14:13:36.840Z` |
| Receipt hash | `4030413021b5b88c2913b6fc5fda5819f9413099b0f8c6cfe7f4dda137783f92` |
| Issuer | [`GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U`](https://stellar.expert/explorer/testnet/account/GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U) |
| Transaction | [`cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7`](https://stellar.expert/explorer/testnet/tx/cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7) |
| Personal data on chain | None. Hash only. |

## How it works

1. The private record stays off chain with its owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text (`src/receipt.js`).
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`intake_receipt`) and a hash memo (`src/demo-testnet.js`).
4. A verifier recomputes the hash from the record the owner chooses to reveal, and compares it with the anchored hash.

There is no Soroban contract in this build. The anchor is a classic Stellar transaction. The demo key is a throwaway testnet key generated in memory and never saved or printed, so the issuer above proves the anchor happened, not a production identity.

## What is on chain, and what is not

On chain: receipt hash, ManageData entry name, issuer account, transaction timestamp.

Never on chain: record text, names, addresses, amounts, or document contents.

## Honest scope

Working testnet proof of concept. Production identity, sponsor countersignature, payments, telephony integration, and mainnet deployment are not claimed.

## Organizer checklist

- Public repo with full source: this repo. App source is in `src/`, front end source is `public/index.html`, tests are in `test/`, and proof data is in `proof.json` and `SUBMISSION.md`.
- Who it is for: law firms and home service owners who need proof that follow-up happened.
- How it works: see "How it works" above. Private record stays off chain, only its SHA-256 hash is anchored.
- Stellar proof: no Soroban contract is claimed in this build. The Stellar testnet transaction is `cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7`, issuer `GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U`, receipt hash `4030413021b5b88c2913b6fc5fda5819f9413099b0f8c6cfe7f4dda137783f92`, also in `proof.json` above.
- Live link: no public live demo link is claimed for this repo. Run it locally with the command below.
- Video: no YouTube or Vimeo link is claimed in this README, and no hosted demo video is claimed. Video is optional for this hackathon.
- Unfinished or mocked: testnet proof of concept, throwaway Friendbot-funded issuer key generated in memory and never saved, so the issuer proves the anchor happened and is not a production identity. Production identity, sponsor countersignature, payments, telephony or office integration, legal advice where relevant, and mainnet deployment are not claimed. See "Honest scope" above.

## How to run

Environment variables: none required. No secrets are needed to run tests, serve the front end, or verify the committed proof. `npm run demo` creates a fresh throwaway testnet account, anchors a new hash, and overwrites `proof.json`, so verify the committed proof first and run demo last.

```bash
npm install
npm test
npm start
# open http://localhost:4173

# Optional, last: anchor a fresh testnet proof and overwrite proof.json
npm run demo
```
