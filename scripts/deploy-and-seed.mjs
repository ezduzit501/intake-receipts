// Deploys the intake-sla contract to Stellar testnet and seeds one fictional
// law firm with a short story that walks every lead state:
//   Waiting (flagged overdue), Responded, ConsultBooked, and Closed as
//   Retained, NotAFit and Lost, plus one late response (a breach).
// It also exercises add_staff, remove_staff and set_sla.
//
// Every account is a fresh throwaway testnet keypair funded by friendbot.
// No secret is written to disk or printed. The public record of what happened
// (contract ID, wasm hash, every transaction hash with its explorer link)
// goes to deployments/testnet.json and web/deployment.json.
//
// This contract moves no money, so no token is involved. Fees are paid in
// testnet XLM from the friendbot-funded accounts.
//
// Usage: npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   (Node 20+)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const FRIENDBOT = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const EXPLORER = "https://stellar.expert/explorer/testnet";
// Same contract source, two builds. The deploy picks the one the live
// network supports (see scripts/build-wasm.sh).
const BUILDS = [
  { file: "artifacts/intake_sla.wasm", minProtocol: 30, sdk: "30.1.0" },
  { file: "artifacts/intake_sla.sdk27.wasm", minProtocol: 27, sdk: "27.0.6" },
];

// The demo SLA target. Short so the breach part of the story fits in a run.
const SLA_SECONDS = 60;
const SLA_AFTER_CHANGE = 120;

const server = new rpc.Server(RPC_URL);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txs = [];

// ---------- helpers ----------

async function fund(label) {
  const kp = Keypair.random();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(`${FRIENDBOT}?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label}: ${kp.publicKey()}`);
      return kp;
    }
    log(`friendbot ${res.status} for ${label}, retry ${attempt}`);
    await sleep(3000 * attempt);
  }
  throw new Error(`friendbot failed for ${label}`);
}

async function submit(signer, op, label) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const hash = sent.hash;
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = got.returnValue ? scValToNative(got.returnValue) : null;
      txs.push({ label, hash, url: `${EXPLORER}/tx/${hash}`, ledger: got.ledger });
      log(`ok ${label} ${hash}`);
      return { hash, value };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${label}: transaction ${hash} failed`);
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for ${hash}`);
}

const u32 = (v) => nativeToScVal(Number(v), { type: "u32" });
const u64 = (v) => nativeToScVal(BigInt(v), { type: "u64" });
const str = (v) => nativeToScVal(v, { type: "string" });
const addr = (kp) => new Address(kp.publicKey()).toScVal();
const bytes32 = (buf) => xdr.ScVal.scvBytes(buf);
// A unit enum variant is encoded as a vec holding one symbol.
const variant = (name) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]);

function call(contractId, signer, method, args, label) {
  const op = new Contract(contractId).call(method, ...args);
  return submit(signer, op, label ?? method);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest();

// A firm hashes its own lead record with a random salt it keeps, so low
// entropy data like a phone number can not be guessed from the hash. The
// salt is thrown away here because the records are fictional.
const leadHash = (fictionalRecord) => sha256(Buffer.concat([randomBytes(32), Buffer.from(fictionalRecord)]));

// ---------- main ----------

async function main() {
  const latest = await server.getLatestLedger();
  const protocol = Number(latest.protocolVersion);
  log(`testnet ledger ${latest.sequence}, protocol ${protocol}`);
  const pick = BUILDS.find((b) => protocol >= b.minProtocol);
  if (!pick) throw new Error(`testnet protocol ${protocol} is older than any committed build`);
  const wasm = readFileSync(join(ROOT, pick.file));
  const wasmHash = sha256(wasm);
  log(`using ${pick.file} (soroban-sdk ${pick.sdk}), sha256 ${wasmHash.toString("hex")}`);

  // Roles. Fictional firm, fictional people, throwaway keys.
  const owner = await fund("firm owner");
  const intake = await fund("intake coordinator");
  const phone = await fund("phone system key");
  const temp = await fund("temporary staff");

  // 1. Upload and deploy. No constructor.
  await submit(owner, Operation.uploadContractWasm({ wasm }), "upload wasm");
  const created = await submit(
    owner,
    Operation.createCustomContract({
      address: new Address(owner.publicKey()),
      wasmHash,
      salt: randomBytes(32),
    }),
    "deploy contract",
  );
  const contractId = created.value;
  log(`contract ${contractId}`);
  const c = (signer, method, args, label) => call(contractId, signer, method, args, label);

  // 2. Firm and staff.
  const reg = await c(
    owner,
    "register_firm",
    [addr(owner), str("Harbor & Pine Law (fictional demo firm)"), u64(SLA_SECONDS)],
    `register firm, SLA ${SLA_SECONDS} s`,
  );
  const firmId = Number(reg.value);
  await c(owner, "add_staff", [u32(firmId), addr(intake)], "owner adds intake coordinator");
  await c(owner, "add_staff", [u32(firmId), addr(phone)], "owner adds phone system key");
  await c(owner, "add_staff", [u32(firmId), addr(temp)], "owner adds temporary staff");
  await c(owner, "remove_staff", [u32(firmId), addr(temp)], "owner removes temporary staff");

  const leads = {};
  const logLead = async (key, signer, source, record, label) => {
    const r = await c(signer, "log_lead", [u32(firmId), addr(signer), bytes32(leadHash(record)), variant(source)], label);
    leads[key] = { id: Number(r.value), source, fictionalRecord: record };
    return leads[key].id;
  };
  const respond = (id, signer, outcome, label) => c(signer, "respond", [u32(id), addr(signer), variant(outcome)], label);
  const book = (id, signer, label) => c(signer, "book", [u32(id), addr(signer)], label);
  const close = (id, signer, outcome, label) => c(signer, "close", [u32(id), addr(signer), variant(outcome)], label);

  // 3. Two inquiries answered fast. Each is answered right after it is
  // logged, so a slow RPC round trip can not push it past the target.
  const a = await logLead("retained", phone, "Call", "Fictional caller A: car wreck, wants a consult", "lead A logged by phone key (Call)");
  await respond(a, intake, "Reached", "lead A first response: Reached (inside SLA)");
  const b = await logLead("notAFit", intake, "Web", "Fictional web form B: landlord dispute", "lead B logged by intake (Web)");
  await respond(b, intake, "Text", "lead B first response: Text (inside SLA)");
  await book(a, intake, "lead A consult booked");
  await close(a, intake, "Retained", "lead A closed: Retained");
  await close(b, intake, "NotAFit", "lead B closed: Not a fit");

  // 4. Two inquiries nobody answers in time.
  const cLead = await logLead("lateLost", phone, "Text", "Fictional text C: DUI question", "lead C logged by phone key (Text)");
  const d = await logLead("ignored", intake, "Referral", "Fictional referral D: estate question", "lead D logged by intake (Referral)");

  // 5. Owner raises the target. Only leads logged from now on use it.
  await c(owner, "set_sla", [u32(firmId), u64(SLA_AFTER_CHANGE)], `owner sets SLA to ${SLA_AFTER_CHANGE} s (new leads only)`);
  const e = await logLead("booked", phone, "Call", "Fictional caller E: workplace injury", "lead E logged by phone key (Call), SLA 120 s");
  const f = await logLead("responded", intake, "Web", "Fictional web form F: name change", "lead F logged by intake (Web), SLA 120 s");

  // 6. Wait past the 60 second target of C and D.
  const contractLead = async (id) => {
    const sim = await server.simulateTransaction(
      new TransactionBuilder(await server.getAccount(owner.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(new Contract(contractId).call("lead", u32(id)))
        .setTimeout(30)
        .build(),
    );
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    return scValToNative(sim.result.retval);
  };
  const leadD = await contractLead(d);
  const dueAt = Number(leadD.received_at) + SLA_SECONDS + 10;
  while (Math.floor(Date.now() / 1000) < dueAt) {
    log(`waiting for lead D to pass its target (${dueAt - Math.floor(Date.now() / 1000)} s)`);
    await sleep(10_000);
  }

  // 7. E and F are still inside their 120 second target. Answer them first.
  await respond(e, intake, "Reached", "lead E first response: Reached (inside SLA)");
  await respond(f, phone, "NoAnswer", "lead F first response: No answer (left open)");
  await book(e, intake, "lead E consult booked (left open)");

  // 8. Late response for C (a breach), then it is lost. D is never answered:
  // anyone can put that on the record, here a fresh outside account.
  await respond(cLead, phone, "Voicemail", "lead C first response: Voicemail (late, breach)");
  await close(cLead, intake, "Lost", "lead C closed: Lost");
  const outsider = await fund("outside observer");
  await c(outsider, "mark_overdue", [u32(d)], "anyone flags lead D overdue (breach on record)");

  const out = {
    network: "testnet",
    rpcUrl: RPC_URL,
    protocolVersion: protocol,
    sorobanSdk: pick.sdk,
    contractId,
    contractUrl: `${EXPLORER}/contract/${contractId}`,
    wasmFile: pick.file,
    wasmSha256: wasmHash.toString("hex"),
    deployedAt: new Date().toISOString(),
    note: "Fictional demo firm and fictional leads. Only salted SHA-256 hashes went on chain.",
    demoFirmId: firmId,
    demoAccounts: {
      owner: owner.publicKey(),
      intake: intake.publicKey(),
      phoneSystem: phone.publicKey(),
      removedStaff: temp.publicKey(),
      outsideObserver: outsider.publicKey(),
    },
    demoLeads: leads,
    transactions: txs,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  writeFileSync(join(ROOT, "deployments/testnet.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "web/deployment.json"), JSON.stringify(out, null, 2) + "\n");
  log("wrote deployments/testnet.json and web/deployment.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
