import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import * as sim from "../web/sim.js";

const T0 = 1_767_000_000;
const hx = (i) => createHash("sha256").update(`fictional lead ${i}`).digest("hex");

function firm(sla = 300) {
  const s = sim.createState();
  const id = sim.registerFirm(s, { owner: "owner", name: "Test Firm (fictional)", slaSeconds: sla, now: T0 });
  sim.addStaff(s, { firmId: id, signer: "owner", staff: "maya" });
  return { s, id };
}

const code = (name) => (err) => err instanceof sim.SimError && err.name === name;

test("error codes match the contract enum", () => {
  const src = readFileSync(new URL("../contracts/intake-sla/src/lib.rs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("pub enum Error {"), src.indexOf("}", src.indexOf("pub enum Error {")));
  const fromRust = Object.fromEntries([...body.matchAll(/(\w+) = (\d+),/g)].map((m) => [m[1], Number(m[2])]));
  const fromJs = Object.fromEntries(Object.entries(sim.ERRORS).map(([k, [c]]) => [k, c]));
  assert.deepEqual(fromJs, fromRust);
});

test("register validates name and SLA", () => {
  const s = sim.createState();
  assert.throws(() => sim.registerFirm(s, { owner: "o", name: "", slaSeconds: 300, now: T0 }), code("InvalidName"));
  assert.throws(() => sim.registerFirm(s, { owner: "o", name: "x".repeat(65), slaSeconds: 300, now: T0 }), code("InvalidName"));
  assert.throws(() => sim.registerFirm(s, { owner: "o", name: "ok", slaSeconds: 0, now: T0 }), code("InvalidSla"));
  assert.throws(() => sim.registerFirm(s, { owner: "o", name: "ok", slaSeconds: sim.MAX_SLA_SECONDS + 1, now: T0 }), code("InvalidSla"));
  assert.equal(sim.registerFirm(s, { owner: "o", name: "ok", slaSeconds: 1, now: T0 }), 1);
});

test("staff rules", () => {
  const { s, id } = firm();
  assert.equal(sim.isStaff(s, id, "owner"), true);
  assert.equal(sim.isStaff(s, id, "maya"), true);
  assert.throws(() => sim.addStaff(s, { firmId: id, signer: "maya", staff: "x" }), sim.AuthError);
  assert.throws(() => sim.addStaff(s, { firmId: id, signer: "owner", staff: "maya" }), code("AlreadyStaff"));
  assert.throws(() => sim.removeStaff(s, { firmId: id, signer: "owner", staff: "owner" }), code("CannotRemoveOwner"));
  sim.removeStaff(s, { firmId: id, signer: "owner", staff: "maya" });
  assert.equal(sim.isStaff(s, id, "maya"), false);
  assert.throws(() => sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Call", now: T0 }), code("NotStaff"));
});

test("full story matches the Rust test numbers", () => {
  const { s, id } = firm();
  const L = (i, src, at) => sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(i), source: src, now: T0 + at });
  const a = L(1, "Call", 10);
  const b = L(2, "Web", 20);
  const c = L(3, "Text", 30);
  const d = L(4, "Referral", 40);
  const e = L(5, "Call", 50);
  assert.equal(sim.respond(s, { leadId: a, staff: "maya", outcome: "Reached", now: T0 + 100 }), 90);
  assert.equal(sim.respond(s, { leadId: b, staff: "maya", outcome: "Text", now: T0 + 220 }), 200);
  assert.equal(sim.respond(s, { leadId: c, staff: "owner", outcome: "Voicemail", now: T0 + 330 }), 300);
  assert.equal(sim.respond(s, { leadId: d, staff: "maya", outcome: "Reached", now: T0 + 1040 }), 1000);
  sim.markOverdue(s, { leadId: e, now: T0 + 1040 });
  sim.book(s, { leadId: a, staff: "maya", now: T0 + 1040 });
  sim.book(s, { leadId: d, staff: "maya", now: T0 + 1040 });
  sim.close(s, { leadId: a, staff: "maya", outcome: "Retained", now: T0 + 1040 });
  sim.close(s, { leadId: b, staff: "maya", outcome: "NotAFit", now: T0 + 1040 });
  sim.close(s, { leadId: d, staff: "owner", outcome: "Lost", now: T0 + 1040 });
  const sc = sim.scorecard(s, id);
  assert.equal(sc.stats.total_leads, 5);
  assert.equal(sc.stats.within_sla, 3);
  assert.equal(sc.stats.breaches, 2);
  assert.equal(sc.stats.fastest_seconds, 90);
  assert.equal(sc.stats.slowest_seconds, 1000);
  assert.equal(sc.sla_bps, 6000);
  assert.equal(sc.avg_response_seconds, 397);
  assert.equal(sc.booked_bps, 4000);
  assert.equal(sc.retained_bps, 2000);
  assert.equal(sc.waiting, 1);
});

test("duplicate and zero hashes are rejected", () => {
  const { s, id } = firm();
  sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Call", now: T0 });
  assert.throws(() => sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Web", now: T0 }), code("DuplicateLead"));
  assert.throws(() => sim.logLead(s, { firmId: id, staff: "maya", leadHash: "0".repeat(64), source: "Web", now: T0 }), code("InvalidHash"));
  assert.throws(() => sim.logLead(s, { firmId: id, staff: "maya", leadHash: "abc", source: "Web", now: T0 }), code("InvalidHash"));
});

test("first response only, inclusive boundary, overdue counts once", () => {
  const { s, id } = firm(60);
  const a = sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Call", now: T0 });
  const b = sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(2), source: "Call", now: T0 });
  sim.respond(s, { leadId: a, staff: "maya", outcome: "Reached", now: T0 + 60 });
  assert.throws(() => sim.respond(s, { leadId: a, staff: "maya", outcome: "Reached", now: T0 + 61 }), code("AlreadyResponded"));
  assert.equal(s.leads[a].within_sla, true);
  assert.throws(() => sim.markOverdue(s, { leadId: b, now: T0 + 60 }), code("NotOverdue"));
  sim.markOverdue(s, { leadId: b, now: T0 + 61 });
  assert.throws(() => sim.markOverdue(s, { leadId: b, now: T0 + 62 }), code("AlreadyFlagged"));
  sim.respond(s, { leadId: b, staff: "maya", outcome: "Voicemail", now: T0 + 500 });
  const st = sim.scorecard(s, id).stats;
  assert.equal(st.breaches, 1);
  assert.equal(st.within_sla, 1);
  assert.equal(st.responded, 2);
});

test("SLA change applies to new leads only", () => {
  const { s, id } = firm(300);
  const old = sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Call", now: T0 });
  assert.throws(() => sim.setSla(s, { firmId: id, signer: "maya", slaSeconds: 60 }), sim.AuthError);
  sim.setSla(s, { firmId: id, signer: "owner", slaSeconds: 60 });
  const fresh = sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(2), source: "Call", now: T0 });
  sim.respond(s, { leadId: old, staff: "maya", outcome: "Reached", now: T0 + 120 });
  sim.respond(s, { leadId: fresh, staff: "maya", outcome: "Reached", now: T0 + 120 });
  assert.equal(s.leads[old].within_sla, true);
  assert.equal(s.leads[fresh].within_sla, false);
});

test("pipeline order and placeholder outcomes", () => {
  const { s, id } = firm();
  const a = sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(1), source: "Call", now: T0 });
  assert.throws(() => sim.book(s, { leadId: a, staff: "maya", now: T0 }), code("NotResponded"));
  assert.throws(() => sim.close(s, { leadId: a, staff: "maya", outcome: "Lost", now: T0 }), code("NotResponded"));
  assert.throws(() => sim.respond(s, { leadId: a, staff: "maya", outcome: "None", now: T0 }), code("InvalidOutcome"));
  sim.respond(s, { leadId: a, staff: "maya", outcome: "Reached", now: T0 + 5 });
  sim.book(s, { leadId: a, staff: "maya", now: T0 + 6 });
  assert.throws(() => sim.book(s, { leadId: a, staff: "maya", now: T0 + 7 }), code("AlreadyBooked"));
  assert.throws(() => sim.close(s, { leadId: a, staff: "maya", outcome: "None", now: T0 }), code("InvalidOutcome"));
  sim.close(s, { leadId: a, staff: "maya", outcome: "Retained", now: T0 + 8 });
  assert.throws(() => sim.close(s, { leadId: a, staff: "maya", outcome: "Lost", now: T0 + 9 }), code("AlreadyClosed"));
  const tl = sim.leadTimeline(s.leads[a]).map((e) => e.kind);
  assert.deepEqual(tl, ["received", "ok", "booked", "closed"]);
});

test("paging caps at 25", () => {
  const { s, id } = firm();
  for (let i = 1; i <= 30; i++) sim.logLead(s, { firmId: id, staff: "maya", leadHash: hx(i), source: "Web", now: T0 });
  assert.equal(sim.firmLeads(s, id, 0, 100).length, 25);
  assert.equal(sim.firmLeads(s, id, 25, 25).length, 5);
  assert.equal(sim.allFirmLeads(s, id).length, 30);
});

test("seeded demo touches every state and is self consistent", () => {
  const { state, firmId, now } = sim.seedDemo(hx);
  const leads = sim.allFirmLeads(state, firmId);
  const statuses = new Set(leads.map((l) => l.status));
  for (const st of sim.STATUSES) assert.ok(statuses.has(st), `missing ${st}`);
  assert.ok(leads.some((l) => l.breached && l.status === "Waiting"));
  assert.ok(leads.some((l) => l.breached && l.status !== "Waiting"));
  const sc = sim.scorecard(state, firmId);
  assert.equal(sc.decided, sc.stats.within_sla + sc.stats.breaches);
  assert.equal(sc.stats.total_leads, leads.length);
  assert.equal(sim.overdueUnflagged(leads, now).length, 0);
});

test("formatters and RPC decoding", () => {
  assert.equal(sim.formatDuration(0), "0s");
  assert.equal(sim.formatDuration(75), "1m 15s");
  assert.equal(sim.formatDuration(120), "2m");
  assert.equal(sim.formatDuration(3700), "1h 1m");
  assert.equal(sim.formatDuration(90000), "1d 1h");
  assert.equal(sim.formatBps(6667), "66.7%");
  const lead = sim.normalizeLead({
    id: 3, firm_id: 1, lead_hash: new Uint8Array(32).fill(255), source: ["Web"], logged_by: "GABC",
    received_at: 10n, sla_seconds: 300n, status: ["Responded"], responded_at: 40n, response_seconds: 30n,
    responded_by: "GDEF", response_outcome: ["Reached"], within_sla: true, breached: false,
    booked_at: 0n, closed_at: 0n, close_outcome: ["None"],
  });
  assert.equal(lead.source, "Web");
  assert.equal(lead.status, "Responded");
  assert.equal(lead.response_seconds, 30);
  assert.equal(lead.lead_hash, "ff".repeat(32));
  const sc = sim.normalizeScorecard({ firm_id: 1, name: "F", sla_seconds: 300n, waiting: 1, decided: 2, sla_bps: 5000, avg_response_seconds: 45n, booked_bps: 0, retained_bps: 0, stats: { total_leads: 3, total_response_seconds: 90n } });
  assert.equal(sc.stats.total_response_seconds, 90);
  assert.equal(sc.stats.booked, 0);
});

test("deployment file, if present, has no secrets and links every tx", () => {
  for (const rel of ["../web/deployment.json", "../deployments/testnet.json"]) {
    const url = new URL(rel, import.meta.url);
    if (!existsSync(url)) continue;
    const text = readFileSync(url, "utf8");
    assert.doesNotMatch(text, /\bS[A-Z2-7]{55}\b/, "looks like a secret key");
    const json = JSON.parse(text);
    assert.match(json.contractId, /^C[A-Z2-7]{55}$/);
    for (const tx of json.transactions) assert.equal(tx.url, `https://stellar.expert/explorer/testnet/tx/${tx.hash}`);
  }
});
