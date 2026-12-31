// Intake SLA dashboard. Static, no build step, read-only.
// Live mode: reads the deployed contract over Soroban RPC (simulated calls,
// no wallet, no signing). Simulation mode: runs web/sim.js in the browser.

import * as sim from "./sim.js";

const RPC_URL_DEFAULT = "https://soroban-testnet.stellar.org";
const PASSPHRASE = "Test SDF Network ; September 2015";
const EXPLORER = "https://stellar.expert/explorer/testnet";
const SDK_SOURCES = [
  "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/+esm",
  "https://esm.sh/@stellar/stellar-sdk@16.4.1",
];
const RING_C = 2 * Math.PI * 58;

const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const app = {
  mode: "sim",
  deployment: null,
  live: null, // { firm, scorecard, leads, now }
  simWorld: null, // { state, firmId, roles, now }
  selected: null,
  playTimer: null,
};

/* ------------------------------------------------------------------ */
/* Data views                                                          */
/* ------------------------------------------------------------------ */

function currentView() {
  if (app.mode === "live" && app.live) return app.live;
  const w = app.simWorld;
  const firm = w.state.firms[w.firmId];
  return {
    firm,
    scorecard: sim.scorecard(w.state, w.firmId),
    leads: sim.allFirmLeads(w.state, w.firmId),
    now: w.now,
  };
}

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  if (app.mode === "sim") return d.toISOString().slice(11, 19);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const short = (h) => `${h.slice(0, 8)}…${h.slice(-6)}`;

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  const v = currentView();
  const sc = v.scorecard;
  const st = sc.stats;
  const target = sim.formatDuration(sc.sla_seconds);

  $("firm-name").textContent = sc.name;
  $("firm-meta").textContent =
    `Firm #${sc.firm_id} · current SLA target ${target} · ${v.firm.staff_count} staff key${v.firm.staff_count === 1 ? "" : "s"} plus the owner`;
  $("clock-label").textContent = app.mode === "sim" ? "Simulated clock (UTC)" : "Read from testnet at";
  $("clock-time").textContent = app.mode === "sim" ? fmtTime(v.now) : new Date(v.now * 1000).toLocaleTimeString();

  // Ring
  const pct = sc.sla_bps / 10000;
  const fill = $("ring-fill");
  fill.style.strokeDasharray = `${RING_C}`;
  fill.style.strokeDashoffset = `${RING_C * (1 - (sc.decided ? pct : 0))}`;
  fill.classList.toggle("mid", sc.decided > 0 && pct < 0.9 && pct >= 0.7);
  fill.classList.toggle("low", sc.decided > 0 && pct < 0.7);
  $("ring-pct").textContent = sc.decided ? sim.formatBps(sc.sla_bps) : "--";
  $("ring-text").textContent = sc.decided ? `${st.within_sla} of ${sc.decided} inside target` : "No decided leads yet";
  const unflagged = sim.overdueUnflagged(v.leads, v.now).length;
  $("ring-foot").textContent =
    unflagged > 0
      ? `${unflagged} waiting lead${unflagged === 1 ? " is" : "s are"} past target and not flagged yet. Anyone can flag ${unflagged === 1 ? "it" : "them"}.`
      : `Each lead is judged against the target in force when it was logged.`;

  // KPIs
  $("kpi-avg").textContent = st.responded ? sim.formatDuration(sc.avg_response_seconds) : "--";
  $("kpi-fast").textContent = st.responded ? sim.formatDuration(st.fastest_seconds) : "--";
  $("kpi-slow").textContent = st.responded ? sim.formatDuration(st.slowest_seconds) : "--";
  $("kpi-wait").textContent = String(sc.waiting);
  $("kpi-breach").textContent = String(st.breaches);
  $("kpi-ret").textContent = String(st.retained);

  renderFunnel(sc);
  renderBreaches(v);
  renderLeads(v);
  renderTimeline(v);
  renderConsoleState(v);
}

function renderFunnel(sc) {
  const rows = sim.funnel(sc);
  const top = Math.max(1, rows[0].value);
  $("funnel").innerHTML = rows
    .map(
      (r) => `<li><span>${esc(r.label)}</span>
        <span class="bar" aria-hidden="true"><span style="width:${(r.value / top) * 100}%"></span></span>
        <span class="num">${r.value}<small>${rows[0].value ? Math.round((r.value / rows[0].value) * 100) : 0}%</small></span></li>`,
    )
    .join("");
}

function renderBreaches(v) {
  const list = v.leads.filter((l) => l.breached).sort((a, b) => b.received_at - a.received_at);
  $("breach-count").textContent = String(list.length);
  if (!list.length) {
    $("breaches").innerHTML = `<li class="empty">No breaches on record.</li>`;
    return;
  }
  $("breaches").innerHTML = list
    .map((l) => {
      const why =
        l.status === "Waiting"
          ? `No response. Flagged overdue. Target ${sim.formatDuration(l.sla_seconds)}.`
          : `Answered after ${sim.formatDuration(l.response_seconds)}. Target ${sim.formatDuration(l.sla_seconds)}.`;
      return `<li data-lead="${l.id}" tabindex="0"><span><b>#${l.id}</b> ${esc(l.source)} · ${esc(fmtTime(l.received_at))}<br><span class="why">${esc(why)}</span></span><span class="chip ${esc(l.status)}">${esc(sim.outcomeLabel(l.status))}</span></li>`;
    })
    .join("");
}

function responseCell(l, now) {
  if (l.status !== "Waiting") {
    return `<span class="${l.within_sla ? "ok" : "late"}">${sim.formatDuration(l.response_seconds)} · ${esc(sim.outcomeLabel(l.response_outcome))}</span>`;
  }
  if (l.breached) return `<span class="late">none · flagged overdue</span>`;
  const left = sim.secondsLeft(l, now);
  return left >= 0
    ? `<span class="waiting">${sim.formatDuration(left)} left</span>`
    : `<span class="late">late by ${sim.formatDuration(-left)} · can be flagged</span>`;
}

function renderLeads(v) {
  const rows = [...v.leads].sort((a, b) => b.id - a.id);
  if (!rows.length) {
    $("lead-rows").innerHTML = `<tr class="empty-row"><td colspan="7">No leads logged yet.</td></tr>`;
    return;
  }
  $("lead-rows").innerHTML = rows
    .map((l) => {
      const status = l.status === "Closed" ? `Closed: ${sim.outcomeLabel(l.close_outcome)}` : sim.outcomeLabel(l.status);
      return `<tr data-lead="${l.id}" tabindex="0" aria-selected="${l.id === app.selected}">
        <td>#${l.id}</td><td>${esc(l.source)}</td><td>${esc(fmtTime(l.received_at))}</td>
        <td><span class="chip ${esc(l.status)}">${esc(status)}</span></td>
        <td>${responseCell(l, v.now)}</td><td>${sim.formatDuration(l.sla_seconds)}</td>
        <td class="hash hide-sm" title="${esc(l.lead_hash)}">${esc(short(l.lead_hash))}</td></tr>`;
    })
    .join("");
}

function renderTimeline(v) {
  const lead = v.leads.find((l) => l.id === app.selected);
  if (!lead) {
    $("timeline").innerHTML = `<p class="muted">Pick a lead from the table or the breaches list.</p>`;
    return;
  }
  const items = sim.leadTimeline(lead);
  // Live reads do not carry the flag time (it lives in the lead_overdue event).
  if (lead.breached && lead.status === "Waiting" && !lead.flagged_at) {
    items.push({ at: 0, kind: "overdue", text: "Flagged overdue on chain (see the lead_overdue event)" });
  }
  if (lead.status === "Waiting") {
    const left = sim.secondsLeft(lead, v.now);
    items.push({
      at: 0,
      kind: "pending",
      text: left >= 0 ? `Waiting. ${sim.formatDuration(left)} left on the target.` : `Waiting. ${sim.formatDuration(-left)} past the target.`,
    });
  }
  const by = (a) => (a ? esc(/^[GC][A-Z2-7]{55}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a) : "");
  $("timeline").innerHTML = `
    <dl class="tl-head">
      <dt>Lead</dt><dd>#${lead.id} · ${esc(lead.source)}</dd>
      <dt>Hash</dt><dd>${esc(lead.lead_hash)}</dd>
      <dt>Logged by</dt><dd>${by(lead.logged_by)}</dd>
      ${lead.responded_by ? `<dt>Answered by</dt><dd>${by(lead.responded_by)}</dd>` : ""}
      <dt>Target</dt><dd>${sim.formatDuration(lead.sla_seconds)}</dd>
    </dl>
    <ol class="tl">${items
      .map((i) => `<li class="${esc(i.kind)}">${i.at ? `<time>${esc(fmtTime(i.at))}</time>` : ""}${esc(i.text)}</li>`)
      .join("")}</ol>`;
}

function renderConsoleState(v) {
  const isSim = app.mode === "sim";
  $("console").hidden = !isSim;
  const lead = v.leads.find((l) => l.id === app.selected);
  $("sel-pill").textContent = lead ? `#${lead.id} ${sim.outcomeLabel(lead.status)}` : "none";
  for (const id of ["respond", "book", "overdue", "close"]) $(id).disabled = !lead;
}

function renderProof() {
  const d = app.deployment;
  if (!d) {
    $("proof-new").innerHTML = `
      <dl><dt>Contract</dt><dd>intake-sla: pending deploy</dd>
      <dt>Wasm</dt><dd><code>artifacts/intake_sla.wasm</code>, SHA-256 in <code>artifacts/SHA256SUMS</code></dd>
      <dt>How to deploy</dt><dd><code>npm ci --prefix scripts && node scripts/deploy-and-seed.mjs</code> writes the contract ID and every transaction here.</dd></dl>`;
    return;
  }
  const txs = (d.transactions || [])
    .map((t) => `<li><span>${esc(t.label)}</span><a href="${esc(`${EXPLORER}/tx/${t.hash}`)}" target="_blank" rel="noopener">${esc(t.hash.slice(0, 10))}…</a></li>`)
    .join("");
  $("proof-new").innerHTML = `
    <dl><dt>Contract</dt><dd><a href="${esc(`${EXPLORER}/contract/${d.contractId}`)}" target="_blank" rel="noopener">${esc(d.contractId)}</a></dd>
    <dt>Wasm SHA-256</dt><dd><code>${esc(d.wasmSha256)}</code></dd>
    <dt>Deployed</dt><dd>${esc(d.deployedAt)} on ${esc(d.network)}</dd>
    <dt>Demo firm</dt><dd>#${esc(d.demoFirmId)} (fictional)</dd></dl>
    <h3>Transactions (${(d.transactions || []).length})</h3><ul class="txs">${txs}</ul>`;
}

/* ------------------------------------------------------------------ */
/* Live mode                                                           */
/* ------------------------------------------------------------------ */

async function loadSdk() {
  let last;
  for (const url of SDK_SOURCES) {
    try {
      const mod = await import(url);
      const ns = mod.rpc ? mod : mod.default;
      if (ns && ns.rpc && ns.Contract && ns.scValToNative) return ns;
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error("Stellar SDK did not load");
}

async function loadLive(d) {
  const sdk = await loadSdk();
  const server = new sdk.rpc.Server(d.rpcUrl || RPC_URL_DEFAULT);
  const read = async (method, ...args) => {
    const source = new sdk.Account(sdk.Keypair.random().publicKey(), "0");
    const tx = new sdk.TransactionBuilder(source, { fee: sdk.BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(new sdk.Contract(d.contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const res = await server.simulateTransaction(tx);
    if (sdk.rpc.Api.isSimulationError(res)) throw new Error(res.error);
    return sdk.scValToNative(res.result.retval);
  };
  const u32 = (n) => sdk.nativeToScVal(Number(n), { type: "u32" });
  const firmId = Number(d.demoFirmId || 1);
  const rawFirm = await read("firm", u32(firmId));
  const scorecard = sim.normalizeScorecard(await read("scorecard", u32(firmId)));
  const leads = [];
  for (let start = 0; start < scorecard.stats.total_leads; start += sim.MAX_PAGE) {
    const page = await read("firm_leads", u32(firmId), u32(start), u32(sim.MAX_PAGE));
    for (const raw of page) leads.push(sim.normalizeLead(raw));
  }
  return {
    firm: { id: firmId, name: String(rawFirm.name), sla_seconds: Number(rawFirm.sla_seconds), staff_count: Number(rawFirm.staff_count) },
    scorecard,
    leads,
    now: Math.floor(Date.now() / 1000),
  };
}

async function loadDeployment() {
  try {
    const res = await fetch("./deployment.json", { cache: "no-store" });
    if (!res.ok) return null;
    const d = await res.json();
    return /^C[A-Z2-7]{55}$/.test(d.contractId || "") ? d : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Simulation mode                                                     */
/* ------------------------------------------------------------------ */

function randomHex(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return sim.bytesToHex(b);
}

async function saltedHash(note) {
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  const data = new Uint8Array([...salt, ...new TextEncoder().encode(note)]);
  if (crypto.subtle) return sim.bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  return randomHex(32); // non-secure context: still a unique fictional id
}

function seed(empty = false) {
  if (empty) {
    const state = sim.createState();
    const roles = { owner: "OWNER (fictional)", intake: "INTAKE DESK (fictional)", phone: "PHONE SYSTEM KEY (fictional)" };
    const now = 1_767_000_000;
    const firmId = sim.registerFirm(state, { owner: roles.owner, name: "Harbor & Pine Law (fictional)", slaSeconds: 300, now });
    sim.addStaff(state, { firmId, signer: roles.owner, staff: roles.intake });
    sim.addStaff(state, { firmId, signer: roles.owner, staff: roles.phone });
    app.simWorld = { state, firmId, roles, now };
  } else {
    app.simWorld = sim.seedDemo(() => randomHex(32));
  }
  app.simWorld.roles.stranger = "STRANGER (fictional)";
  app.selected = null;
}

function signer() {
  return app.simWorld.roles[$("actor").value];
}

function toast(msg, kind = "good") {
  const t = $("toast");
  t.textContent = msg;
  t.className = `toast ${kind}`;
}

function attempt(label, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") {
      return r.then(
        (v) => (render(), v),
        (e) => fail(label, e),
      );
    }
    render();
    return r;
  } catch (e) {
    fail(label, e);
  }
}

function fail(label, e) {
  if (e instanceof sim.SimError) toast(`${label} rejected: Error #${e.code} ${e.name}. ${e.message}`, "err");
  else if (e instanceof sim.AuthError) toast(`${label} rejected: ${e.message}`, "err");
  else toast(`${label} failed: ${e.message}`, "err");
  render();
}

function advance(seconds) {
  app.simWorld.now += seconds;
  render();
}

function wireConsole() {
  document.querySelectorAll("[data-advance]").forEach((b) =>
    b.addEventListener("click", () => advance(Number(b.dataset.advance))),
  );
  $("play").addEventListener("click", () => {
    const on = !app.playTimer;
    $("play").setAttribute("aria-pressed", String(on));
    if (on) app.playTimer = setInterval(() => advance(1), 100);
    else {
      clearInterval(app.playTimer);
      app.playTimer = null;
    }
  });

  $("set-sla").addEventListener("click", () =>
    attempt("Set SLA", () => {
      const w = app.simWorld;
      sim.setSla(w.state, { firmId: w.firmId, signer: signer(), slaSeconds: Number($("sla-input").value) });
      toast(`SLA target is now ${sim.formatDuration(Number($("sla-input").value))} for new leads. Old leads keep theirs.`);
    }),
  );

  $("log-lead").addEventListener("click", () =>
    attempt("Log lead", async () => {
      const w = app.simWorld;
      const hash = await saltedHash($("note").value || "fictional");
      const id = sim.logLead(w.state, { firmId: w.firmId, staff: signer(), leadHash: hash, source: $("source").value, now: w.now });
      app.selected = id;
      $("hash-out").textContent = `sha256(salt + note) = ${hash}`;
      toast(`Lead #${id} logged at ${fmtTime(w.now)}. The note itself was discarded.`);
    }),
  );

  const onLead = (label, fn) => () =>
    attempt(label, () => {
      if (!app.selected) throw new Error("select a lead first");
      return fn(app.simWorld, app.selected);
    });

  $("respond").addEventListener(
    "click",
    onLead("Respond", (w, leadId) => {
      const s = sim.respond(w.state, { leadId, staff: signer(), outcome: $("resp-outcome").value, now: w.now });
      const l = w.state.leads[leadId];
      toast(`Lead #${leadId} answered after ${sim.formatDuration(s)}. ${l.within_sla ? "Inside target." : "Late: counted as a breach."}`, l.within_sla ? "good" : "err");
    }),
  );
  $("book").addEventListener(
    "click",
    onLead("Book", (w, leadId) => {
      sim.book(w.state, { leadId, staff: signer(), now: w.now });
      toast(`Consult booked for lead #${leadId}.`);
    }),
  );
  $("overdue").addEventListener(
    "click",
    onLead("Flag overdue", (w, leadId) => {
      sim.markOverdue(w.state, { leadId, now: w.now });
      toast(`Lead #${leadId} flagged overdue. It counts as a breach even if nobody ever calls back.`, "err");
    }),
  );
  $("close").addEventListener(
    "click",
    onLead("Close", (w, leadId) => {
      sim.close(w.state, { leadId, staff: signer(), outcome: $("close-outcome").value, now: w.now });
      toast(`Lead #${leadId} closed as ${sim.outcomeLabel($("close-outcome").value)}.`);
    }),
  );

  $("reset-demo").addEventListener("click", () => {
    seed(false);
    toast("Sample morning reloaded. Fictional data.");
    render();
  });
  $("reset-empty").addEventListener("click", () => {
    seed(true);
    toast("Empty firm. Log a lead, move the clock, and watch the scorecard.");
    render();
  });
}

function wireSelection() {
  const pick = (e) => {
    const el = e.target.closest("[data-lead]");
    if (!el) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    if (e.type === "keydown") e.preventDefault();
    app.selected = Number(el.dataset.lead);
    render();
  };
  for (const id of ["lead-rows", "breaches"]) {
    $(id).addEventListener("click", pick);
    $(id).addEventListener("keydown", pick);
  }
}

/* ------------------------------------------------------------------ */
/* Mode switching and boot                                             */
/* ------------------------------------------------------------------ */

function setMode(mode) {
  app.mode = mode;
  app.selected = null;
  $("mode-live").setAttribute("aria-selected", String(mode === "live"));
  $("mode-sim").setAttribute("aria-selected", String(mode === "sim"));
  render();
}

function banner(text, live = false) {
  const b = $("banner");
  b.textContent = text;
  b.classList.toggle("live", live);
  b.hidden = false;
}

async function boot() {
  seed(false);
  wireConsole();
  wireSelection();
  $("mode-sim").addEventListener("click", () => setMode("sim"));
  $("mode-live").addEventListener("click", () => app.live && setMode("live"));

  app.deployment = await loadDeployment();
  renderProof();
  if (!app.deployment) {
    banner("Not deployed yet. Simulation mode with fictional data.");
    setMode("sim");
    return;
  }
  setMode("sim");
  banner("Reading the deployed contract on Stellar testnet…", true);
  try {
    app.live = await loadLive(app.deployment);
    $("mode-live").hidden = false;
    banner(`Live: contract ${app.deployment.contractId.slice(0, 6)}…${app.deployment.contractId.slice(-4)} on testnet. Read-only. Demo firm and leads are fictional.`, true);
    setMode("live");
  } catch (e) {
    banner(`Could not read testnet right now (${e.message}). Showing simulation mode with fictional data.`);
  }
}

boot();
