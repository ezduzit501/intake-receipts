# Intake SLA

**Proof every lead got a callback.** An on-chain speed-to-lead scorecard for small law firms, built on Stellar Soroban.

DoraHacks build 57484 (listed as "Intake Receipts"), Stellar Hacks: Full Orbit.

## Who it is for

- **Small law firm owners** who pay for marketing, an answering service or an intake team, and want to know how fast new inquiries are really answered.
- **Intake vendors and answering services** who want to prove the response times they promise, with a record their client can check on their own.
- **Anyone the firm chooses to show**, like a partner, a referral source or a marketing agency. The scorecard is public to read.

## The problem

A person looking for a lawyer often calls more than one firm. The firm that calls back first has the best shot. Firms pay for ads, answering services and intake staff, but the response time report usually comes from the same vendor being judged, in a spreadsheet anyone can edit. When a lead goes cold, nobody can show what happened or when.

## What Intake SLA does

It keeps a tamper-evident response-time record, with no client data on chain.

- A firm registers with an SLA target in seconds, for example 300 (five minutes).
- When an inquiry arrives, staff, or the key the firm's phone system signs with, logs it. Only a **salted SHA-256 hash** of the firm's own lead record goes on chain.
- The contract stamps `received_at` from the **ledger clock**. The caller can not pass a time, so a lead can not be backdated.
- The **first** response is measured on the same clock and fixed for good. Later calls are rejected.
- If nobody answers in time, **anyone** can call `mark_overdue`. An ignored lead still counts as a breach. Hiding leads does not help the score.
- Bookings and outcomes (Retained, Not a fit, Lost) are recorded too.
- The firm's stats are updated on every event, so `scorecard(firm_id)` is one cheap read: SLA % in basis points, average, fastest and slowest response, bookings, outcomes and how many leads are still waiting.

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant Owner as Firm owner
    participant Staff as Intake staff or phone system key
    participant C as intake-sla contract
    participant Anyone as Anyone (vendor, partner, public)

    Owner->>C: register_firm(owner, name, sla_seconds)
    Owner->>C: add_staff(firm_id, staff)
    Note over Staff: New inquiry. Firm hashes its own record<br/>with a random salt it keeps.
    Staff->>C: log_lead(firm_id, staff, lead_hash, source)
    C-->>C: received_at = ledger time, duplicate hash rejected
    alt answered
        Staff->>C: respond(lead_id, staff, outcome)
        C-->>C: response_seconds = now - received_at, within_sla, stats updated
        Staff->>C: book(lead_id, staff)
        Staff->>C: close(lead_id, staff, Retained / NotAFit / Lost)
    else nobody answers in time
        Anyone->>C: mark_overdue(lead_id)
        C-->>C: breach counted once, stays on record
    end
    Anyone->>C: scorecard(firm_id), firm_leads(...), lead_by_hash(...)
```

```mermaid
stateDiagram-v2
    [*] --> Waiting: log_lead
    Waiting --> Waiting: mark_overdue (breach, anyone)
    Waiting --> Responded: respond (first only)
    Responded --> ConsultBooked: book
    Responded --> Closed: close
    ConsultBooked --> Closed: close
    Closed --> [*]
```

## Contract API

Contract: `contracts/intake-sla/src/lib.rs`. soroban-sdk 30.1.0. No constructor and no token: this contract moves no money.

| Function | Who signs | Effect |
|---|---|---|
| `register_firm(owner, name, sla_seconds) -> u32` | `owner` | Creates a firm. Name 1 to 64 bytes. SLA 1 second to 7 days. |
| `add_staff(firm_id, staff)` | firm owner | Adds a staff address. The owner is always allowed and is not listed. |
| `remove_staff(firm_id, staff)` | firm owner | Removes a staff address. The owner can not be removed. |
| `set_sla(firm_id, sla_seconds)` | firm owner | New target for leads logged from now on. Each lead keeps its own target. |
| `log_lead(firm_id, staff, lead_hash, source) -> u32` | `staff` (must be firm staff) | Logs an inquiry. `source`: Call, Web, Text, Referral. Ledger time. Duplicate or all-zero hash rejected. |
| `respond(lead_id, staff, outcome) -> u64` | `staff` | First response only. `outcome`: Reached, Voicemail, Text, NoAnswer. Returns seconds. |
| `mark_overdue(lead_id)` | nobody | Waiting lead past its target counts as a breach. Once per lead. |
| `book(lead_id, staff)` | `staff` | Consultation booked. Needs a response first. |
| `close(lead_id, staff, outcome)` | `staff` | Final outcome: Retained, NotAFit, Lost. Needs a response first. |
| `scorecard(firm_id) -> Scorecard` | read | Stats plus `sla_bps`, `avg_response_seconds`, `booked_bps`, `retained_bps`, `waiting`, `decided`. |
| `stats`, `firm`, `lead`, `firm_leads(firm_id, start, limit)`, `lead_by_hash`, `is_staff`, `firm_count`, `lead_count` | read | Reads. `firm_leads` pages up to 25. |

Rules worth knowing:

- `sla_bps = within_sla * 10000 / (within_sla + breaches)`. Leads still inside their window are not counted yet. A response at exactly the target is inside it.
- A lead flagged overdue and answered later is one breach, not two. Its response time still goes into the average.
- Every state change emits an event: `firm_registered`, `staff_added`, `staff_removed`, `sla_changed`, `lead_logged`, `lead_responded`, `lead_overdue`, `lead_booked`, `lead_closed`.
- 17 typed errors (`#[contracterror]`), for example `NotStaff = 3`, `DuplicateLead = 8`, `AlreadyResponded = 9`, `NotOverdue = 13`.
- Counters use checked math and return `Overflow` instead of wrapping. Storage TTLs are extended on every touch.
- `ResponseOutcome::None` and `CloseOutcome::None` are only placeholders stored on a lead before the event happens. Passing them as an argument returns `InvalidOutcome`.

### Keep client data off chain

The firm hashes its own record, for example its internal lead id plus a timestamp, together with a random salt that it keeps. Without the salt, a hash of a phone number could be guessed. With it, the hash proves "this exact record was logged at this time" only to someone the firm shows the record and salt to. Nothing on chain names a person.

## Stellar tech used

- **Soroban smart contract** in Rust, soroban-sdk 30.1.0, built for `wasm32v1-none`. The same source is also built against soroban-sdk 27.0.6 in case the network is on Protocol 27 to 29. The deploy script reads the live protocol version and picks the matching build. Both wasm files run in the test suite, and every test except the sdk 30 wasm run also passes when the source is compiled against sdk 27 (an older host can not load the newer wasm).
- **Ledger timestamp** as the only clock (`env.ledger().timestamp()`).
- **`require_auth`** on the owner for admin calls and on the named staff address for lead writes.
- **Persistent and instance storage** with TTL extension, typed `#[contracttype]` structs and enums, `#[contractevent]` events.
- **Soroban RPC** from the browser for read-only `simulateTransaction` calls, with `@stellar/stellar-sdk` 16.4.
- **Friendbot** funded throwaway testnet accounts in the deploy script.

## How to run

Environment variables: none required. No secrets are needed for anything below.

```bash
# Contract: 29 unit tests, including runs of both committed wasm builds
cargo test

# Simulation logic tests (Node 20+)
npm test

# Dashboard at http://localhost:4173
npm start
```

**Deploy from GitHub, no local setup:** open this repo's **Actions** tab, pick **Deploy to testnet**, press **Run workflow**. It runs `scripts/deploy-and-seed.mjs` on GitHub's machines with fresh throwaway testnet accounts and commits `deployments/testnet.json` and `web/deployment.json` back to `main`.


Deploy your own copy to testnet and seed the fictional demo firm (needs network access to soroban-testnet.stellar.org and friendbot):

```bash
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

It makes fresh throwaway keypairs, funds them with friendbot, uploads `artifacts/intake_sla.wasm` (or the sdk 27 build on an older protocol), deploys it, and runs a story that touches every state: two fast answers (one retained, one not a fit), an SLA change, one late answer (breach, then lost), one lead nobody answers (flagged overdue by an outside account), one booked consult left open, and one response left open. It writes `deployments/testnet.json` and `web/deployment.json` with the contract ID, wasm hash and every transaction hash with its stellar.expert link. It never writes or prints a secret. The same steps run from the **Deploy to testnet** GitHub Action (manual trigger).

### Build the wasm

soroban-sdk 30 must be built through the Stellar CLI. The script rebuilds both committed files and rewrites `artifacts/SHA256SUMS`. The builds are reproducible: a rebuild gives the same hashes.

```bash
cargo install --locked stellar-cli@30.1.0 --no-default-features
./scripts/build-wasm.sh
sha256sum -c artifacts/SHA256SUMS
```

## Dashboard

`web/` is static HTML, CSS and JavaScript with no build step.

- If `web/deployment.json` exists, it reads the live contract over Soroban RPC (read-only, no wallet) and links every transaction to stellar.expert.
- If not, it shows **"Not deployed yet. Simulation mode with fictional data."** and runs `web/sim.js`, a pure JavaScript mirror of the contract rules. You can log leads, move a simulated clock, answer, flag, book and close, sign as a stranger to see the rejections, and watch the SLA ring, KPIs, funnel and breach list move.
- `test/sim.test.mjs` checks the mirror, including that its error codes match the Rust enum.

## Testnet proof

**`intake-sla` is deployed on Stellar testnet** (December 31, 2026, protocol 30, by this repo's Deploy to testnet GitHub Action).

- Contract ID: `CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CDA5CQDSSVEQ5M4JZBZKPDLXVR7THOE6C2RQG6LHKZEZCX6PWLUC3GU4))
- Deploy transaction: `2aa86368b7ce491b0a6ff8345f7c8ad62c4091d2a217435297c07c4d6d0e5705` ([stellar.expert](https://stellar.expert/explorer/testnet/tx/2aa86368b7ce491b0a6ff8345f7c8ad62c4091d2a217435297c07c4d6d0e5705))
- Wasm SHA-256 on chain: `515e3ffd781f4a2587521048a35ee0dfe52583c1b1cf3cfe9d6f6fb76d97bbaf`, the same as `artifacts/SHA256SUMS`.
- All 25 transactions (upload, deploy and demo seeding), each labeled with its explorer link: [`deployments/testnet.json`](deployments/testnet.json).

Committed wasm (SHA-256, also in `artifacts/SHA256SUMS`):

- `artifacts/intake_sla.wasm` (soroban-sdk 30.1.0): `515e3ffd781f4a2587521048a35ee0dfe52583c1b1cf3cfe9d6f6fb76d97bbaf`
- `artifacts/intake_sla.sdk27.wasm` (soroban-sdk 27.0.6): `28ee5a43e757611835ea52c5e250b3fdb7a9eac8f8d65f528ff1c687631f1603`

**v1 proof (earlier version).** Made by the earlier version of this repo, a 9-line SHA-256 helper that anchored one hash with a classic ManageData transaction and a hash memo. It is not a Soroban contract and was not made by the code in `contracts/`. Kept in `proofs/v1-2026-12-25.json`.

- Transaction: [`cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7`](https://stellar.expert/explorer/testnet/tx/cb334cb347a47352a2d2644056022e4be3131cdcdc268e2ec18e230fbf4af7b7)
- Issuer: `GCR5KEOIWY4AF6X6JXQVAKCJZLXTK3U5DGJH7LM6GX3M3GAIRRAOPN6U` (throwaway testnet key)

## Honest scope

- **Real:** the Soroban contract, its 29 tests, both committed wasm builds and their hashes, the deploy script, the simulation and its tests, the dashboard, CI.
- **Simulated:** the seeded demo leads on chain are fictional, and without a network the dashboard falls back to a labeled simulation. All firms, leads and people are fictional.
- **Not done yet:** no phone system or CRM integration: a firm would call `log_lead` from its own system. No wallet in the dashboard. No mainnet. No paying customers, partners or users are claimed.
- **Known limits:** the ledger clock moves in steps of about 5 seconds, so response times are accurate to a ledger, not to the second. The contract proves when a lead was logged and answered on chain. It can not prove a call happened in real life. That still depends on staff logging honestly and promptly, which the timestamps make visible.

Not legal advice. This tool tracks response times. It does not judge any rule of professional conduct.

## Code map

```
contracts/intake-sla/src/lib.rs    contract: types, errors, events, storage, functions
contracts/intake-sla/src/test.rs   29 tests: story, rules, errors, auth, events, wasm smoke
artifacts/intake_sla.wasm          release build (sdk 30), hashes in artifacts/SHA256SUMS
artifacts/intake_sla.sdk27.wasm    same source built with sdk 27 for older protocols
scripts/build-wasm.sh              rebuilds both wasm files and SHA256SUMS
scripts/deploy-and-seed.mjs        testnet deploy and fictional seed story
web/index.html, styles.css, app.js dashboard (live read or simulation)
web/sim.js                         pure JS mirror of the contract rules
test/sim.test.mjs                  node --test suite for the mirror
proofs/v1-2026-12-25.json          earlier v1 classic transaction proof
.github/workflows/                 CI and manual testnet deploy
```

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas.

## License

MIT. See `LICENSE`.
