import { discover, explainBlocked, describeCondition, effectiveStatus, poolOf, type CoalitionProposal } from "./core/mechanism";
import { buildScenario, placeholderIdentities, C_VARIANTS, PARTY_LABELS, type Letter, type Role } from "./core/scenario";
import type { ExecutionConfig, PreparedRun, ExecutionEvidence, ServiceStatus } from "./api-types";
import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app")!;
const SIM_NOW = 1_000n;
const SIM_EXPIRY = SIM_NOW + 86_400n;
const identities = placeholderIdentities();
const EXISTING: Letter[] = ["A", "B", "C"];

const state = {
  config: { cVariant: "original", removed: [] as Letter[], amended: {} as Partial<Record<Letter, number>> } as ExecutionConfig,
  selected: null as string | null, // letters of the selected proposal's additions, e.g. "EF"
  service: null as ServiceStatus | null,
  serviceError: "",
  prepared: null as PreparedRun | null,
  evidence: null as ExecutionEvidence | null,
  busy: "",
  error: "",
};

function h(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function compute() {
  const specs = buildScenario({ identities, groupNonce: 1n, expiresAt: SIM_EXPIRY }).specs.map((s) =>
    s.letter === "C" ? { ...s, requires: C_VARIANTS[state.config.cVariant].spec } : s);
  const amended = Object.fromEntries(Object.entries(state.config.amended).map(([k, v]) => [k, BigInt(v!)])) as Partial<Record<Letter, bigint>>;
  const scenario = buildScenario({ identities, groupNonce: 1n, expiresAt: SIM_EXPIRY, specs, removed: new Set(state.config.removed), amendedUnits: amended });
  const pool = poolOf(scenario.commitments);
  const targets = EXISTING.filter((l) => !state.config.removed.includes(l)).map((l) => scenario.idOf[l]);
  const t0 = performance.now();
  const result = discover(pool, targets, SIM_NOW);
  const ms = performance.now() - t0;
  const letter = (id: string) => scenario.letterOf.get(id) ?? `?${id.slice(0, 6)}`;
  const blocked = explainBlocked(pool, targets, letter);
  return { scenario, pool, targets, result, ms, letter, blocked };
}

const lettersOf = (ids: string[], letter: (id: string) => string) => ids.map(letter).sort().join("");
const party = (role: Role) => PARTY_LABELS[role].replace(" (synthetic)", "");
const units = (x: bigint) => `${x}`;

function render() {
  const { scenario, result, ms, letter, blocked, targets } = compute();
  const proposals: CoalitionProposal[] = result.status === "ok" ? result.proposals : [];
  if (state.selected && !proposals.some((p) => lettersOf(p.additions, letter) === state.selected)) {
    state.selected = null;
    state.prepared = null;
  }
  const selected = proposals.find((p) => lettersOf(p.additions, letter) === state.selected) ?? null;
  const selectedLetters = new Set(selected ? selected.coalition.map(letter) : []);
  const live = Boolean(state.service?.configured);

  const cards = scenario.specs.map((spec) => {
    const removed = state.config.removed.includes(spec.letter);
    const c = scenario.commitments.find((x) => scenario.letterOf.get(x.id) === spec.letter);
    const status = c ? effectiveStatus(c, SIM_NOW) : "removed";
    const amount = c ? c.amount : spec.units;
    const cond = c ? describeCondition(c.condition, letter) : "";
    const amendedNote = c && state.config.amended[spec.letter] !== undefined
      ? `<p class="warn">Terms changed, so this commitment has a new ID. References to the original ${spec.letter} no longer match it.</p>` : "";
    const controls = [
      spec.letter === "C" ? `<label class="mini">Condition <select data-cvariant>${Object.entries(C_VARIANTS).map(([k, v]) => `<option value="${k}" ${k === state.config.cVariant ? "selected" : ""}>${h(v.label)}</option>`).join("")}</select></label>` : "",
      `<button class="mini-button" data-toggle="${spec.letter}">${removed ? "Restore" : spec.status === "escrowed" ? "Withdraw" : "Remove"}</button>`,
      !removed && spec.status !== "escrowed" ? `<label class="mini">Amount <input type="number" min="1" max="99" step="1" value="${amount}" data-amend="${spec.letter}"></label>` : "",
    ].join("");
    return `<article class="commitment ${spec.status === "escrowed" ? "anchor" : "option"} ${selectedLetters.has(spec.letter) ? "included" : ""} ${removed ? "removed" : ""}">
      <div class="commit-top"><span class="letter">${spec.letter}</span><span class="pill status-${h(status)}">${h(status === "escrowed" ? "EXISTING · ESCROWED" : status === "hypothetical" ? "HYPOTHETICAL" : String(status).toUpperCase())}</span><span class="amount">${amount}<small> units</small></span></div>
      <h3>${h(party(spec.owner))} → ${h(party(spec.beneficiary))}</h3>
      <p class="requires"><b>Requires:</b> ${removed ? "—" : h(cond)}</p>
      <p class="why">${h(spec.why)}</p>
      ${amendedNote}
      <div class="commit-meta"><span>${c ? `ID ${h(c.id.slice(0, 10))}…` : "not in pool"}</span>${selectedLetters.has(spec.letter) ? '<span class="included-mark">in selected coalition</span>' : ""}</div>
      <div class="controls">${controls}</div>
    </article>`;
  }).join("");

  const blockedIds = new Set(blocked.map((b) => b.id));
  const why = targets.length === 0 ? `<li>No existing commitments remain.</li>` : targets.map((id) => {
    const c = scenario.commitments.find((x) => x.id === id)!;
    const b = blocked.find((x) => x.id === id);
    const missing = b ? b.unmet.map((u) => u.replace(/^needs (\S+) in the same settlement$/, "$1")).join(", ") : "";
    return `<li class="${blockedIds.has(id) ? "unmet" : "met"}"><b>${h(letter(id))}</b> requires ${h(describeCondition(c.condition, letter))}: ${b ? `not satisfied by the existing commitments (missing ${h(missing)})` : "satisfied within the existing commitments"}</li>`;
  }).join("") + (blocked.length ? `<li class="summary">A coalition settles all together or not at all, so one unmet condition blocks every existing commitment.</li>` : `<li class="summary">The existing commitments can settle on their own.</li>`);

  const discoveryInfo = result.status === "ok"
    ? `Searched ${result.subsetsEvaluated} combinations of ${result.candidatesConsidered} candidate commitments in ${ms.toFixed(1)} ms. ${h(result.bounds)}`
    : result.status === "bound_exceeded" ? `Pool exceeds the declared search bound. ${h(result.bounds)}` : h(result.reason);

  const pathCards = proposals.length ? proposals.map((p, i) => {
    const key = lettersOf(p.additions, letter);
    const payers = Object.entries(p.additionalByOwner).map(([o, v]) => `${party(scenario.roleOf.get(o)!)} ${v}`).join(", ");
    const receipts = Object.entries(p.receiptsByRecipient).map(([r, v]) => `${party(scenario.roleOf.get(r)!)} ${v}`).join(" · ");
    return `<button class="path-card ${state.selected === key ? "selected" : ""}" data-path="${key}" type="button">
      <span class="path-kicker">PATH ${i + 1} · ADD ${key.split("").join(" + ")}</span>
      <strong>${p.additions.length} additional commitment${p.additions.length === 1 ? "" : "s"} · ${units(p.additionalAmount)} additional units</strong>
      <span>Paid by the joiners: ${h(payers)}</span>
      <span>${units(p.unlockedExisting)} existing units unlocked · ${units(p.totalExecutable)} total executable</span>
      <span class="receipts">Receipts: ${h(receipts)}</span>
      <span class="ids">Settles ${p.coalition.map(letter).sort().join(", ")} in one transaction · ${p.signers.length} signatures</span>
    </button>`;
  }).join("") : `<div class="empty">No combination of the available commitments can unlock the existing ones. Restore a commitment or change C's condition.</div>`;

  const badge = live
    ? `<span class="mode-badge live"><i></i> STELLAR TESTNET · SERVICE CONNECTED</span>`
    : `<span class="mode-badge sim"><i></i> LOCAL SIMULATION</span>`;

  app.innerHTML = `
    <header class="topbar"><a class="wordmark" href="#" aria-label="Ripple home"><span class="ripple-mark">r</span> ripple</a>${badge}</header>
    <main>
      <section class="hero">
        <div class="hero-copy"><p class="eyebrow">INTERDEPENDENT COMMITMENTS · PHASE 4C</p><h1>Find the deals that<br><em>only work together.</em></h1>
        <p class="hero-lede">Each party below will pay a different party, but only if specific other payments happen too. Nobody can move first. Ripple searches for the combinations that make every condition true at once, and the Soroban contract settles them in one atomic transaction or not at all.</p></div>
        <div class="scenario-picker"><label>SCENARIO</label><div class="scenario-name">Hidden Cooperation / 001</div><button class="text-button" id="reset">↻ Reset all edits</button></div>
      </section>

      <section class="scenario-intro"><div><span class="scenario-index">A RING OF PAYMENTS ACROSS THREE BENEFICIARIES</span><h2>Rebuild the dock</h2><p>A, B and C are already escrowed but blocked: A needs B, B needs C, and C needs a paid return trip for the barge. D, E and F are hypothetical offers that would each pay the barge, but only if A happens. Edit the commitments and watch the search recompute.</p></div><div class="synthetic-stamp"><span>✳</span> ALL PARTIES ARE SYNTHETIC<br>NO REAL FUNDS</div></section>

      <section class="why-blocked"><span class="eyebrow">1 · WHY THE EXISTING COMMITMENTS ARE BLOCKED</span><ul>${why}</ul></section>

      <section class="workspace">
        <div class="commitments-panel"><div class="section-heading"><div><span class="eyebrow">2 · THE COMMITMENTS (EDITABLE)</span><h2>Who pays whom, on what condition</h2></div><span class="count">${scenario.commitments.length} in pool</span></div><div class="commitment-grid">${cards}</div></div>
        <aside class="path-panel"><div class="section-heading"><div><span class="eyebrow">3 · DISCOVERY</span><h2>Ways to unlock A, B, C</h2></div><span class="discovery-dot">● RECOMPUTED ON EVERY EDIT</span></div>
          <p class="panel-intro">Every path below is inclusion-minimal: remove any added commitment and some condition fails. Paths are ordered by number of additions, then additional units. That order is not a recommendation; each participant chooses by signing one exact coalition.</p>
          <div class="paths">${pathCards}</div>
          <p class="bounds">${discoveryInfo}</p>
          <p class="note">“Units unlocked” is the gross value of payments that can now execute. It is not profit or value created.</p>
        </aside>
      </section>

      <section class="execution" id="execution">
        <div class="execution-copy"><span class="eyebrow">4 · SETTLE THE EXACT COALITION</span><h2>Turn a discovered path into one atomic transaction.</h2>
        <p>The contract re-checks every condition itself. It settles only if every owner in the coalition has signed that exact list of commitment IDs together with every member's registered condition, so nobody can settle a coalition, or a coalition under conditions, that a participant did not choose.</p>
        ${executionState(live, selected, letter)}</div>
        <div class="execution-steps">${executionSteps(live, selected)}</div>
      </section>
      ${state.evidence ? evidenceView(state.evidence) : ""}

      <section class="explainer"><div><span class="eyebrow">WHAT THIS ENABLES</span><h2>Beyond conditional<br>crowdfunding.</h2></div><p>A crowdfunding pledge waits for one total. Here every commitment names the specific other commitments it depends on, each pays a different beneficiary, and dependencies can loop. Ripple finds which offers close the loop, and the escrow contract makes the whole loop happen in one Stellar transaction or not at all.</p></section>
    </main>
    <footer><span>RIPPLE · UNCHARTED LABS</span><span>Stellar Testnet only · Synthetic participants · No real funds</span></footer>`;

  bind();
}

function executionState(live: boolean, selected: CoalitionProposal | null, letter: (id: string) => string): string {
  if (!live) {
    return `<div class="execution-state"><span class="state-icon">◌</span><div><strong>Local simulation only</strong><span>${h(state.serviceError || "No testnet execution service is connected. Discovery above is computed in your browser; nothing is sent to Stellar.")}</span></div></div>`;
  }
  if (state.evidence) {
    const e = state.evidence;
    return `<div class="execution-state ready"><span class="state-icon">✓</span><div><strong>Settled on Stellar Testnet: path ${h(e.letters.split("").join(" + "))}</strong><span>Ledger ${h(e.ledger)}, ${h(e.returnValueStroops)} stroops moved in one transaction. Details below.</span></div></div>`;
  }
  if (state.prepared) {
    const p = state.prepared;
    return `<div class="execution-state ready"><span class="state-icon">✓</span><div><strong>Prepared on testnet terms: path ${h(p.selected.letters.split("").join(" + "))}</strong><span>Fresh group ${h(p.groupId.slice(0, 10))}…, expiry ${h(p.expiresAt)} (ledger time). Every owner will sign exactly these payments under exactly these conditions. If any registered condition differs, the service refuses to sign and the contract refuses to settle.</span>
      <p class="digest-line"><b>Consent digest</b> <span class="mono">${h(p.selected.digest)}</span> <small>${h(p.selected.digestVersion)}: contract, group, and each commitment ID bound to its full condition</small></p>
      <ul class="idlist terms">${p.selected.members.map((m) => `<li><b>${h(m.letter)}</b> ${h(m.id)} · ${h(m.amountStroops)} stroops · ${h(m.status)}<br><small>requires ${h(m.condition)}</small><ol class="condition-terms">${m.conditionTerms.map((t) => `<li>${h(t)}</li>`).join("")}</ol></li>`).join("")}</ul></div></div>`;
  }
  return `<div class="execution-state"><span class="state-icon">⏳</span><div><strong>Stellar Testnet service connected</strong><span>Contract ${h(state.service!.contractId)}. ${selected ? `Selected path adds ${h(lettersOf(selected.additions, letter).split("").join(" + "))}.` : "Select a path to continue."}</span></div></div>`;
}

function executionSteps(live: boolean, selected: CoalitionProposal | null): string {
  const s = state.service;
  const remaining = s?.budget ? `${s.budget.remainingToday} of ${s.budget.perDay} runs left today` : "";
  return `
    <div><b>01</b><span>Prepare</span><small>Server rebuilds the scenario with fresh synthetic testnet identities and re-runs discovery</small></div>
    <div><b>02</b><span>Register and escrow</span><small>Group, A, B, C, then the selected additions, each signed by its owner</small></div>
    <div><b>03</b><span>Settle</span><small>Every owner signs the digest of these IDs and their conditions; one Soroban invocation</small></div>
    <button class="secondary-button" id="prepare" type="button" ${live && selected && !state.busy ? "" : "disabled"}>Prepare selected path on Testnet</button>
    <button class="secondary-button" id="execute" type="button" ${live && state.prepared && !state.busy && !state.evidence ? "" : "disabled"}>Execute on Stellar Testnet <span>↗</span></button>
    <button class="link-button" id="check" type="button">Check testnet service</button>
    <div class="chain-result" aria-live="polite">${h(state.busy || state.error || remaining)}</div>`;
}

function evidenceView(e: ExecutionEvidence): string {
  const rows = e.transfers.map((t) => `<tr><td>${h(t.letter)}</td><td>${h(t.from)}</td><td>${h(t.to)}</td><td class="num">${h(t.amountStroops)}</td></tr>`).join("");
  const bal = Object.keys(e.balancesAfterStroops).map((k) => `<tr><td>${h(k)}</td><td class="num">${h(e.balancesBeforeSettlementStroops[k] ?? "")}</td><td class="num">${h(e.balancesAfterStroops[k])}</td></tr>`).join("");
  return `<section class="evidence"><span class="eyebrow">5 · LEDGER EVIDENCE · STELLAR TESTNET</span>
    <h2>Settled in ledger ${h(e.ledger)}</h2>
    <p><b>Settlement transaction</b> <a href="${h(e.settlementUrl)}" target="_blank" rel="noreferrer">${h(e.settlementHash)} ↗</a></p>
    <p><b>Contract</b> <span class="mono">${h(e.contractId)}</span> · <b>Digest</b> <span class="mono">${h(e.digest)}</span></p>
    <p class="digest-line"><small>Checked before signing: prepared, rebuilt from the registered conditions, the contract's own view and every authorisation request all equal this digest.</small></p>
    <table><thead><tr><th>Commitment</th><th>From</th><th>To</th><th>Stroops</th></tr></thead><tbody>${rows}</tbody></table>
    <details><summary>Balances before and after settlement</summary><table><thead><tr><th>Account</th><th>Before</th><th>After</th></tr></thead><tbody>${bal}</tbody></table></details>
    <details><summary>Commitment states, events and resources</summary><pre>${h(JSON.stringify({ states: e.statesAfter, events: e.events, resources: e.resources, registrations: e.registrationHashes }, null, 2))}</pre></details>
  </section>`;
}

function bind() {
  document.querySelector("#reset")?.addEventListener("click", () => {
    state.config = { cVariant: "original", removed: [], amended: {} };
    state.selected = null; state.prepared = null; state.evidence = null; state.error = "";
    render();
  });
  document.querySelector<HTMLSelectElement>("[data-cvariant]")?.addEventListener("change", (e) => {
    state.config.cVariant = (e.currentTarget as HTMLSelectElement).value; state.prepared = null; render();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
    const l = b.dataset.toggle as Letter;
    state.config.removed = state.config.removed.includes(l) ? state.config.removed.filter((x) => x !== l) : [...state.config.removed, l];
    state.prepared = null; render();
  }));
  document.querySelectorAll<HTMLInputElement>("[data-amend]").forEach((i) => i.addEventListener("change", () => {
    const l = i.dataset.amend as Letter;
    const v = Math.max(1, Math.min(99, Math.trunc(Number(i.value) || 1)));
    const original = { D: 10, E: 4, F: 5 }[l as "D"];
    if (v === original) delete state.config.amended[l]; else state.config.amended[l] = v;
    state.prepared = null; render();
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-path]").forEach((b) => b.addEventListener("click", () => {
    state.selected = b.dataset.path!; state.prepared = null; state.evidence = null; render();
  }));
  document.querySelector("#prepare")?.addEventListener("click", prepare);
  document.querySelector("#execute")?.addEventListener("click", execute);
  document.querySelector("#check")?.addEventListener("click", checkService);
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status}).`);
  return data as T;
}

async function prepare() {
  if (!state.selected) return;
  state.busy = "Preparing exact testnet terms…"; state.error = ""; render();
  try {
    state.prepared = await api<PreparedRun>("/api/prepare", { config: state.config, letters: state.selected });
  } catch (e) { state.error = e instanceof Error ? e.message : String(e); }
  state.busy = ""; render();
}

async function execute() {
  if (!state.prepared) return;
  state.busy = "Registering escrows and settling on Stellar Testnet. This takes about a minute…"; state.error = ""; render();
  try {
    state.evidence = await api<ExecutionEvidence>("/api/execute", { runId: state.prepared.runId, coalition: state.prepared.selected.coalition });
    void checkService();
  } catch (e) { state.error = e instanceof Error ? e.message : String(e); }
  state.busy = ""; render();
  document.querySelector(".evidence")?.scrollIntoView({ behavior: "smooth" });
}

async function checkService() {
  try {
    state.service = await api<ServiceStatus>("/api/status");
    state.serviceError = state.service.configured ? "" : state.service.message;
  } catch {
    state.service = null;
    state.serviceError = "No testnet execution service is reachable from this page. Discovery is computed in your browser; nothing is sent to Stellar.";
  }
  render();
}

render();
void checkService();
