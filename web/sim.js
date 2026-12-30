// Pure JavaScript mirror of the intake-sla contract rules.
// The web app uses it for simulation mode, and test/sim.test.mjs checks it.
// It runs in the browser and in Node. No DOM, no network, no clock: every
// call that needs a time takes `now` in seconds, like the ledger timestamp.

export const SOURCES = ["Call", "Web", "Text", "Referral"];
export const RESPONSE_OUTCOMES = ["Reached", "Voicemail", "Text", "NoAnswer"];
export const CLOSE_OUTCOMES = ["Retained", "NotAFit", "Lost"];
export const STATUSES = ["Waiting", "Responded", "ConsultBooked", "Closed"];

export const MIN_SLA_SECONDS = 1;
export const MAX_SLA_SECONDS = 7 * 24 * 60 * 60;
export const MAX_NAME_LEN = 64;
export const MAX_PAGE = 25;

/** Contract error codes, same numbers as `Error` in contracts/intake-sla/src/lib.rs. */
export const ERRORS = {
  FirmNotFound: [1, "No firm with that id."],
  LeadNotFound: [2, "No lead with that id."],
  NotStaff: [3, "That address is not staff for this firm."],
  AlreadyStaff: [4, "That address is already staff."],
  InvalidSla: [5, "SLA target must be 1 second to 7 days."],
  InvalidName: [6, "Firm name must be 1 to 64 bytes."],
  InvalidHash: [7, "Lead hash can not be all zeros."],
  DuplicateLead: [8, "This lead hash was already logged for this firm."],
  AlreadyResponded: [9, "This lead already has its first response."],
  NotResponded: [10, "Record a response first."],
  AlreadyBooked: [11, "A consult is already booked for this lead."],
  AlreadyClosed: [12, "This lead is closed."],
  NotOverdue: [13, "This lead is not past its SLA target yet."],
  AlreadyFlagged: [14, "This lead is already flagged overdue."],
  Overflow: [15, "Number overflow."],
  CannotRemoveOwner: [16, "The owner can not be removed."],
  InvalidOutcome: [17, "Pick a real outcome."],
};

export const ERROR_BY_CODE = Object.fromEntries(
  Object.entries(ERRORS).map(([name, [code, msg]]) => [code, [name, msg]]),
);

export class SimError extends Error {
  constructor(name) {
    const [code, msg] = ERRORS[name];
    super(msg);
    this.name = name;
    this.code = code;
  }
}

/**
 * A missing signature. On chain this is a host auth error from
 * `require_auth`, not one of the contract's numbered errors.
 */
export class AuthError extends Error {
  constructor(role) {
    super(`${role} signature missing. On chain the host rejects the call before the contract runs.`);
    this.name = "AuthError";
    this.code = 0;
  }
}

const fail = (name) => {
  throw new SimError(name);
};

const ZERO_HASH = "0".repeat(64);

export function emptyStats() {
  return {
    total_leads: 0,
    responded: 0,
    within_sla: 0,
    breaches: 0,
    booked: 0,
    retained: 0,
    not_a_fit: 0,
    lost: 0,
    total_response_seconds: 0,
    fastest_seconds: 0,
    slowest_seconds: 0,
  };
}

/** A fresh, empty contract state. Plain JSON, so it can be cloned or saved. */
export function createState() {
  return { firms: {}, stats: {}, staff: {}, leads: {}, firmLeads: {}, hashes: {}, firmCount: 0, leadCount: 0, events: [] };
}

function emit(state, type, data) {
  state.events.push({ type, ...data });
}

function loadFirm(state, firmId) {
  return state.firms[firmId] || fail("FirmNotFound");
}

function loadLead(state, leadId) {
  return state.leads[leadId] || fail("LeadNotFound");
}

export function isStaff(state, firmId, who) {
  const firm = loadFirm(state, firmId);
  return firm.owner === who || Boolean(state.staff[firmId]?.includes(who));
}

function requireStaff(state, firm, who) {
  if (!(firm.owner === who || state.staff[firm.id]?.includes(who))) fail("NotStaff");
}

function requireOwner(firm, signer) {
  // Mirrors `firm.owner.require_auth()`. In the browser the "signer" is the
  // role the visitor picked; on chain it is the transaction signature.
  if (signer !== firm.owner) throw new AuthError("Owner");
}

function validateSla(sla) {
  if (!Number.isInteger(sla) || sla < MIN_SLA_SECONDS || sla > MAX_SLA_SECONDS) fail("InvalidSla");
}

function byteLength(s) {
  return new TextEncoder().encode(s).length;
}

export function registerFirm(state, { owner, name, slaSeconds, now }) {
  const len = byteLength(name || "");
  if (len === 0 || len > MAX_NAME_LEN) fail("InvalidName");
  validateSla(slaSeconds);
  const id = ++state.firmCount;
  state.firms[id] = { id, owner, name, sla_seconds: slaSeconds, created_at: now, staff_count: 0 };
  state.stats[id] = emptyStats();
  state.staff[id] = [];
  state.firmLeads[id] = [];
  state.hashes[id] = {};
  emit(state, "firm_registered", { firm_id: id, at: now });
  return id;
}

export function addStaff(state, { firmId, signer, staff }) {
  const firm = loadFirm(state, firmId);
  requireOwner(firm, signer);
  if (staff === firm.owner || state.staff[firmId].includes(staff)) fail("AlreadyStaff");
  state.staff[firmId].push(staff);
  firm.staff_count += 1;
  emit(state, "staff_added", { firm_id: firmId, staff });
}

export function removeStaff(state, { firmId, signer, staff }) {
  const firm = loadFirm(state, firmId);
  requireOwner(firm, signer);
  if (staff === firm.owner) fail("CannotRemoveOwner");
  const list = state.staff[firmId];
  const i = list.indexOf(staff);
  if (i < 0) fail("NotStaff");
  list.splice(i, 1);
  firm.staff_count = Math.max(0, firm.staff_count - 1);
  emit(state, "staff_removed", { firm_id: firmId, staff });
}

export function setSla(state, { firmId, signer, slaSeconds }) {
  const firm = loadFirm(state, firmId);
  requireOwner(firm, signer);
  validateSla(slaSeconds);
  const old = firm.sla_seconds;
  firm.sla_seconds = slaSeconds;
  emit(state, "sla_changed", { firm_id: firmId, old_sla_seconds: old, new_sla_seconds: slaSeconds });
}

export function logLead(state, { firmId, staff, leadHash, source, now }) {
  const firm = loadFirm(state, firmId);
  requireStaff(state, firm, staff);
  const hash = String(leadHash).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash) || hash === ZERO_HASH) fail("InvalidHash");
  if (state.hashes[firmId][hash] !== undefined) fail("DuplicateLead");
  if (!SOURCES.includes(source)) fail("InvalidOutcome");
  const id = ++state.leadCount;
  state.leads[id] = {
    id,
    firm_id: firmId,
    lead_hash: hash,
    source,
    logged_by: staff,
    received_at: now,
    sla_seconds: firm.sla_seconds,
    status: "Waiting",
    responded_at: 0,
    response_seconds: 0,
    responded_by: null,
    response_outcome: "None",
    within_sla: false,
    breached: false,
    booked_at: 0,
    closed_at: 0,
    close_outcome: "None",
    flagged_at: 0, // UI only: the contract keeps this in the lead_overdue event
  };
  state.hashes[firmId][hash] = id;
  state.firmLeads[firmId].push(id);
  state.stats[firmId].total_leads += 1;
  emit(state, "lead_logged", { firm_id: firmId, lead_id: id, at: now });
  return id;
}

export function respond(state, { leadId, staff, outcome, now }) {
  if (!RESPONSE_OUTCOMES.includes(outcome)) fail("InvalidOutcome");
  const lead = loadLead(state, leadId);
  requireStaff(state, loadFirm(state, lead.firm_id), staff);
  if (lead.status !== "Waiting") fail("AlreadyResponded");
  const seconds = now - lead.received_at;
  if (seconds < 0) fail("Overflow");
  const within = !lead.breached && seconds <= lead.sla_seconds;
  const st = state.stats[lead.firm_id];
  st.responded += 1;
  st.total_response_seconds += seconds;
  if (st.responded === 1) {
    st.fastest_seconds = seconds;
    st.slowest_seconds = seconds;
  } else {
    st.fastest_seconds = Math.min(st.fastest_seconds, seconds);
    st.slowest_seconds = Math.max(st.slowest_seconds, seconds);
  }
  if (within) st.within_sla += 1;
  else if (!lead.breached) st.breaches += 1;
  Object.assign(lead, {
    status: "Responded",
    responded_at: now,
    response_seconds: seconds,
    responded_by: staff,
    response_outcome: outcome,
    within_sla: within,
    breached: !within,
  });
  emit(state, "lead_responded", { firm_id: lead.firm_id, lead_id: leadId, at: now, response_seconds: seconds, within_sla: within });
  return seconds;
}

export function markOverdue(state, { leadId, now }) {
  const lead = loadLead(state, leadId);
  if (lead.status !== "Waiting") fail("AlreadyResponded");
  if (lead.breached) fail("AlreadyFlagged");
  if (now <= lead.received_at + lead.sla_seconds) fail("NotOverdue");
  state.stats[lead.firm_id].breaches += 1;
  lead.breached = true;
  lead.flagged_at = now;
  emit(state, "lead_overdue", { firm_id: lead.firm_id, lead_id: leadId, at: now });
}

export function book(state, { leadId, staff, now }) {
  const lead = loadLead(state, leadId);
  requireStaff(state, loadFirm(state, lead.firm_id), staff);
  if (lead.status === "Waiting") fail("NotResponded");
  if (lead.status === "ConsultBooked") fail("AlreadyBooked");
  if (lead.status === "Closed") fail("AlreadyClosed");
  state.stats[lead.firm_id].booked += 1;
  lead.status = "ConsultBooked";
  lead.booked_at = now;
  emit(state, "lead_booked", { firm_id: lead.firm_id, lead_id: leadId, at: now });
}

export function close(state, { leadId, staff, outcome, now }) {
  if (!CLOSE_OUTCOMES.includes(outcome)) fail("InvalidOutcome");
  const lead = loadLead(state, leadId);
  requireStaff(state, loadFirm(state, lead.firm_id), staff);
  if (lead.status === "Waiting") fail("NotResponded");
  if (lead.status === "Closed") fail("AlreadyClosed");
  const st = state.stats[lead.firm_id];
  if (outcome === "Retained") st.retained += 1;
  else if (outcome === "NotAFit") st.not_a_fit += 1;
  else st.lost += 1;
  lead.status = "Closed";
  lead.closed_at = now;
  lead.close_outcome = outcome;
  emit(state, "lead_closed", { firm_id: lead.firm_id, lead_id: leadId, at: now, outcome });
}

/** `part / whole` in basis points, rounded down, like the contract. */
export function bps(part, whole) {
  return whole === 0 ? 0 : Math.floor((part * 10000) / whole);
}

/** Builds a scorecard from a firm and its stats, the same math as `scorecard()`. */
export function deriveScorecard(firm, stats) {
  const decided = stats.within_sla + stats.breaches;
  return {
    firm_id: firm.id,
    name: firm.name,
    sla_seconds: firm.sla_seconds,
    stats: { ...stats },
    waiting: stats.total_leads - stats.responded,
    decided,
    sla_bps: bps(stats.within_sla, decided),
    avg_response_seconds: stats.responded === 0 ? 0 : Math.floor(stats.total_response_seconds / stats.responded),
    booked_bps: bps(stats.booked, stats.total_leads),
    retained_bps: bps(stats.retained, stats.total_leads),
  };
}

export function scorecard(state, firmId) {
  return deriveScorecard(loadFirm(state, firmId), state.stats[firmId]);
}

export function firmLeads(state, firmId, start = 0, limit = MAX_PAGE) {
  loadFirm(state, firmId);
  const ids = state.firmLeads[firmId];
  return ids.slice(start, start + Math.min(limit, MAX_PAGE)).map((id) => state.leads[id]);
}

export function allFirmLeads(state, firmId) {
  loadFirm(state, firmId);
  return state.firmLeads[firmId].map((id) => state.leads[id]);
}

// ---------------------------------------------------------------- view helpers

/** Waiting leads past their target that nobody has flagged yet. */
export function overdueUnflagged(leads, now) {
  return leads.filter((l) => l.status === "Waiting" && !l.breached && now > l.received_at + l.sla_seconds);
}

/** Seconds left before a waiting lead breaches. Negative once late. */
export function secondsLeft(lead, now) {
  return lead.received_at + lead.sla_seconds - now;
}

/** Funnel counts for the pipeline chart. */
export function funnel(sc) {
  const s = sc.stats;
  return [
    { key: "logged", label: "Leads logged", value: s.total_leads },
    { key: "responded", label: "Responded", value: s.responded },
    { key: "within", label: "Inside SLA", value: s.within_sla },
    { key: "booked", label: "Consult booked", value: s.booked },
    { key: "retained", label: "Retained", value: s.retained },
  ];
}

/** Ordered timeline entries for one lead. */
export function leadTimeline(lead) {
  const out = [{ at: lead.received_at, kind: "received", text: `Inquiry logged (${lead.source})` }];
  if (lead.flagged_at) out.push({ at: lead.flagged_at, kind: "overdue", text: "Flagged overdue: no response inside the target" });
  if (lead.status !== "Waiting" && lead.responded_at) {
    out.push({
      at: lead.responded_at,
      kind: lead.within_sla ? "ok" : "late",
      text: `First response: ${lead.response_outcome} after ${formatDuration(lead.response_seconds)}${lead.within_sla ? "" : " (late)"}`,
    });
  }
  if (lead.booked_at) out.push({ at: lead.booked_at, kind: "booked", text: "Consultation booked" });
  if (lead.closed_at) out.push({ at: lead.closed_at, kind: "closed", text: `Closed: ${outcomeLabel(lead.close_outcome)}` });
  return out.sort((a, b) => a.at - b.at);
}

export function outcomeLabel(o) {
  return { NotAFit: "Not a fit", NoAnswer: "No answer", ConsultBooked: "Consult booked" }[o] || o;
}

/** 0 -> "0s", 75 -> "1m 15s", 3700 -> "1h 1m". */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (s < 60) return `${s}s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? `${m}m ${r}s` : `${m}m`;
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** 6000 -> "60.0%". */
export function formatBps(v) {
  return `${(Number(v) / 100).toFixed(1)}%`;
}

// ---------------------------------------------------------------- RPC decoding

/** scValToNative turns a unit enum into ["Variant"]. Accept either form. */
function enumName(v) {
  if (Array.isArray(v)) return String(v[0]);
  if (v && typeof v === "object" && "tag" in v) return String(v.tag);
  return String(v);
}

const num = (v) => (typeof v === "bigint" ? Number(v) : Number(v ?? 0));

/** Turns a Lead read over Soroban RPC into the plain shape the UI uses. */
export function normalizeLead(raw) {
  const hash = raw.lead_hash instanceof Uint8Array ? bytesToHex(raw.lead_hash) : String(raw.lead_hash);
  return {
    id: num(raw.id),
    firm_id: num(raw.firm_id),
    lead_hash: hash,
    source: enumName(raw.source),
    logged_by: String(raw.logged_by),
    received_at: num(raw.received_at),
    sla_seconds: num(raw.sla_seconds),
    status: enumName(raw.status),
    responded_at: num(raw.responded_at),
    response_seconds: num(raw.response_seconds),
    responded_by: raw.responded_by == null ? null : String(raw.responded_by),
    response_outcome: enumName(raw.response_outcome),
    within_sla: Boolean(raw.within_sla),
    breached: Boolean(raw.breached),
    booked_at: num(raw.booked_at),
    closed_at: num(raw.closed_at),
    close_outcome: enumName(raw.close_outcome),
    flagged_at: 0,
  };
}

/** Turns a Scorecard read over Soroban RPC into plain numbers. */
export function normalizeScorecard(raw) {
  const st = {};
  for (const k of Object.keys(emptyStats())) st[k] = num(raw.stats?.[k]);
  return {
    firm_id: num(raw.firm_id),
    name: String(raw.name),
    sla_seconds: num(raw.sla_seconds),
    stats: st,
    waiting: num(raw.waiting),
    decided: num(raw.decided),
    sla_bps: num(raw.sla_bps),
    avg_response_seconds: num(raw.avg_response_seconds),
    booked_bps: num(raw.booked_bps),
    retained_bps: num(raw.retained_bps),
  };
}

export function bytesToHex(u8) {
  return Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- demo data

/**
 * A fictional morning at a fictional firm, used to fill simulation mode.
 * `hashFor(i)` must return a distinct 64-char hex string per lead.
 * Returns { state, firmId, roles, now }.
 */
export function seedDemo(hashFor, start = 1_767_000_000) {
  const state = createState();
  const roles = { owner: "OWNER (fictional)", intake: "INTAKE DESK (fictional)", phone: "PHONE SYSTEM KEY (fictional)" };
  const firmId = registerFirm(state, { owner: roles.owner, name: "Harbor & Pine Law (fictional)", slaSeconds: 300, now: start });
  addStaff(state, { firmId, signer: roles.owner, staff: roles.intake });
  addStaff(state, { firmId, signer: roles.owner, staff: roles.phone });
  const t = (s) => start + s;
  const L = (i, source, at, by = roles.phone) => logLead(state, { firmId, staff: by, leadHash: hashFor(i), source, now: t(at) });
  const a = L(1, "Call", 60);
  const b = L(2, "Web", 240, roles.intake);
  const c = L(3, "Text", 600);
  const d = L(4, "Referral", 900, roles.intake);
  const e = L(5, "Call", 1500);
  const f = L(6, "Web", 2400, roles.intake);
  respond(state, { leadId: a, staff: roles.intake, outcome: "Reached", now: t(130) });
  book(state, { leadId: a, staff: roles.intake, now: t(200) });
  respond(state, { leadId: b, staff: roles.intake, outcome: "Text", now: t(420) });
  respond(state, { leadId: d, staff: roles.owner, outcome: "Reached", now: t(1080) });
  book(state, { leadId: d, staff: roles.intake, now: t(1140) });
  respond(state, { leadId: c, staff: roles.intake, outcome: "Voicemail", now: t(1320) });
  markOverdue(state, { leadId: e, now: t(1900) });
  respond(state, { leadId: f, staff: roles.intake, outcome: "Reached", now: t(2520) });
  close(state, { leadId: b, staff: roles.intake, outcome: "NotAFit", now: t(2600) });
  close(state, { leadId: a, staff: roles.intake, outcome: "Retained", now: t(3000) });
  return { state, firmId, roles, now: t(3060) };
}
