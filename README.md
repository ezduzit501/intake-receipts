# Intake Receipts

Proof every lead got a callback.

Built for law firms and home service owners. Missed calls and slow callbacks leak cases and jobs. Intake Receipts anchors a hash of the call, callback, and consultation record so an owner can prove follow-up happened without putting client details on chain.

## How it works
1. The private record stays off chain with the owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text.
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`intake_receipt`) and a hash memo.
4. A verifier recomputes the hash from the record the owner chooses to reveal.

Categories: missed-call, callback, consultation-booked.

## Stellar testnet proof
See `proof.json` after running the demo. Explorer: https://stellar.expert/explorer/testnet/tx/cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7

No personal data or document text is stored on chain. The demo key is a throwaway testnet key generated in memory and never saved or printed.

## Run
```bash
npm install
npm test
npm run demo
npm start
```
Open http://localhost:4173 after `npm start`.

## Honest scope
Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, and mainnet deployment are not claimed.
