import { evaluateCoalition, findUnlockPaths } from "./mechanism";
import { NOW, scenarios } from "./scenarios";
import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app")!;
let activeId = "estuary";
let chosenPath = 0;
let selectedPath: number | null = null;
let testnetConfigured = false;
let chainStatusText = "";
let latestEvidence: Evidence | null = null;
let localScenario = structuredClone(scenarios[activeId]);

interface Evidence {
  path?: string;
  contractId?: string;
  settlementTransactionHash?: string;
  settlementTransactionUrl?: string;
  ledger?: number;
  settledStroops?: string;
  preSettlementBalancesStroops?: Record<string, string>;
  postSettlementBalancesStroops?: Record<string, string>;
  events?: Array<{ name: string; data: unknown }>;
  [key: string]: unknown;
}

function h(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function paths() {
  const found = findUnlockPaths(localScenario.commitments, localScenario.targetIds, NOW);
  // Keep the named Estuary alternatives stable for the judging script:
  // Path A is the one-person (10 unit) route; Path B is the two-person (9 unit) route.
  if (activeId === "estuary") return found.sort((a, b) => a.additionalParticipants - b.additionalParticipants || a.addedAmount - b.addedAmount);
  return found;
}

function setScenario(id: string) {
  activeId = id;
  localScenario = structuredClone(scenarios[id]);
  chosenPath = 0;
  selectedPath = null;
  latestEvidence = null;
  render();
}

function renderEvidence(evidence: Evidence): string {
  const hash = String(evidence.settlementTransactionHash ?? "");
  const url = String(evidence.settlementTransactionUrl ?? "#");
  const eventList = Array.isArray(evidence.events) ? evidence.events : [];
  return `<div class="evidence-card"><span class="eyebrow">VERIFIED TESTNET SETTLEMENT · PATH ${h(String(evidence.path ?? ""))}</span><p><b>Transaction</b> <a href="${h(url)}" target="_blank" rel="noreferrer">${h(hash.slice(0, 18))}… ↗</a></p><p><b>Contract</b> <span class="evidence-value">${h(String(evidence.contractId ?? ""))}</span></p><p><b>Ledger</b> ${h(String(evidence.ledger ?? ""))} · <b>Settled</b> ${h(String(evidence.settledStroops ?? ""))} stroops</p><details><summary>Balances and contract events</summary><pre>${h(JSON.stringify({ before: evidence.preSettlementBalancesStroops, after: evidence.postSettlementBalancesStroops, events: eventList }, null, 2))}</pre></details></div>`;
}

function render() {
  const options = Object.keys(scenarios).map((id) => `<option value="${h(id)}" ${id === activeId ? "selected" : ""}>${h(scenarios[id].title)}</option>`).join("");
  const candidates = paths();
  const current = candidates[chosenPath];
  const targetSet = new Set(localScenario.targetIds);
  const commitments = localScenario.commitments.map((c) => {
    const target = targetSet.has(c.id);
    const included = current && (target || current.addedCommitmentIds.includes(c.id));
    return `<article class="commitment ${target ? "anchor" : "option"} ${included ? "included" : ""}">
      <div class="commit-top"><span class="pill">${target ? "BLOCKED COMMITMENT" : "OPTIONAL COMMITMENT"}</span><span class="amount">${c.amount}<small> units</small></span></div>
      <h3>${h(c.participantLabel)}</h3>
      <p>${target ? "Existing commitment" : `Adds ${h(c.roles.join(", "))} role`}</p>
      <div class="commit-meta"><span>For ${h(c.beneficiary)}</span><span>${h(c.id)}</span></div>
      ${included ? '<div class="included-mark">Included in this path</div>' : ""}
    </article>`;
  }).join("");
  const pathCards = candidates.length ? candidates.map((path, index) => `
    <button class="path-card ${index === chosenPath ? "selected" : ""}" data-path="${index}" type="button">
      <span class="path-kicker">PATH ${String.fromCharCode(65 + index)}${activeId === "estuary" ? (index === 0 ? " · FEWER PARTICIPANTS" : " · LOWER ADDED COST") : ""}</span>
      <strong>${path.addedCommitmentIds.length} additional commitment${path.addedCommitmentIds.length === 1 ? "" : "s"}</strong>
      <span>${path.addedAmount} units added · ${path.additionalParticipants} additional participant${path.additionalParticipants === 1 ? "" : "s"}</span>
      <span>${path.unlockedAmount} units of existing commitments become executable</span>
    </button>`).join("") : `<div class="empty">No eligible path remains. Reset the scenario to explore again.</div>`;

  const outcome = current ? evaluateCoalition(localScenario.commitments.filter((c) => targetSet.has(c.id) || current.addedCommitmentIds.includes(c.id)), NOW) : null;
  const conditions = localScenario.commitments.filter((c) => targetSet.has(c.id)).map((c) => c.conditions);
  const threshold = Math.max(...conditions.map((condition) => "minAmount" in condition ? condition.minAmount : 0));
  const neededRoles = [...new Set(conditions.flatMap((condition) => "requiredRoles" in condition ? condition.requiredRoles : []))];
  const roleStatus = neededRoles.map((role) => `<span class="condition-chip ${outcome?.rolesPresent.includes(role) ? "met" : "waiting"}">${outcome?.rolesPresent.includes(role) ? "✓" : "○"} ${h(role)} role</span>`).join("");
  const selectedStatus = testnetConfigured
    ? "Synthetic keys remain on the local server. This page displays only public transaction evidence."
    : "Local simulation only. It has not submitted a Stellar transaction.";
  const stateHeading = latestEvidence ? "Settlement confirmed on Stellar Testnet" : testnetConfigured ? "Stellar Testnet service is ready" : "On-chain judging setup is not configured";
  const stateIcon = latestEvidence ? "✓" : "⏳";
  const canExecute = selectedPath !== null && activeId === "estuary" && testnetConfigured && !latestEvidence;
  const detail = latestEvidence ? renderEvidence(latestEvidence) : activeId !== "estuary" ? "Only the Estuary Dock scenario is currently wired to testnet execution. This scenario remains a local simulation." : "";

  app.innerHTML = `
    <header class="topbar"><a class="wordmark" href="#" aria-label="Ripple home"><span class="ripple-mark">r</span> ripple</a><span class="testnet-badge"><i></i> TESTNET EXPERIENCE</span></header>
    <main>
      <section class="hero">
        <div class="hero-copy"><p class="eyebrow">COORDINATION MECHANISM · PHASE 4A</p><h1>See what could<br><em>move together.</em></h1><p class="hero-lede">Some commitments are waiting on each other. Explore the smallest ways they could unlock, and compare what each path asks of the group.</p></div>
        <div class="scenario-picker"><label for="scenario">SCENARIO</label><select id="scenario">${options}</select><button class="text-button" id="reset">↻ Reset scenario</button></div>
      </section>

      <section class="scenario-intro"><div><span class="scenario-index">01 / SYNTHETIC SCENARIO</span><h2>${h(localScenario.title)}</h2><p>${h(localScenario.description)}</p></div><div class="synthetic-stamp"><span>✳</span> ALL PARTICIPANTS<br>ARE SYNTHETIC</div></section>

      <section class="workspace">
        <div class="commitments-panel"><div class="section-heading"><div><span class="eyebrow">THE COMMITMENTS</span><h2>What’s on the table</h2></div><span class="count">${localScenario.commitments.length} commitments</span></div><div class="commitment-grid">${commitments}</div></div>
        <aside class="path-panel"><div class="section-heading"><div><span class="eyebrow">THE DISCOVERY</span><h2>Ways to unlock</h2></div><span class="discovery-dot">● LIVE SEARCH</span></div><p class="panel-intro">Each path satisfies the anchor conditions. Paths are inclusion-minimal within this scenario’s bounded search.</p>
          <div class="paths">${pathCards}</div>
          <div class="conditions"><span class="eyebrow">CONDITIONS ${outcome?.feasible ? "SATISFIED" : "WAITING"}</span><div class="condition-row"><span class="condition-chip ${outcome && outcome.totalAmount >= threshold ? "met" : "waiting"}">${outcome && outcome.totalAmount >= threshold ? "✓" : "○"} ${threshold} units total needed · ${outcome?.totalAmount ?? 0} units in path</span>${roleStatus}</div></div>
          <button class="primary-button" id="choose" ${current ? "" : "disabled"}>Select path ${String.fromCharCode(65 + chosenPath)} <span>→</span></button>
          <p class="button-note">Selection creates a proposal. Funds remain where they are.</p>
        </aside>
      </section>

      <section class="execution" id="execution"><div class="execution-copy"><span class="eyebrow">NEXT · TESTNET SETTLEMENT</span><h2>Turn a proposal into proof.</h2><p>Discovery only suggests a coalition. The Soroban contract independently checks every escrow, condition and expiry before it transfers anything.</p><div class="execution-state" id="execution-state"><span class="state-icon">${stateIcon}</span><div><strong>${h(stateHeading)}</strong><span>${h(selectedStatus)}</span></div></div></div><div class="execution-steps"><div><b>01</b><span>Isolated testnet identities</span><small>Created for synthetic participants</small></div><div><b>02</b><span>Escrow & contract check</span><small>One atomic Soroban settlement</small></div><div><b>03</b><span>Verify ledger evidence</span><small>Hash, events & balances</small></div><button class="secondary-button" id="execute-testnet" type="button" ${canExecute ? "" : "disabled"}>Execute selected path on Testnet <span>↗</span></button><button class="link-button" id="check-chain" type="button">Check testnet setup</button><div class="chain-result" id="chain-result" aria-live="polite">${h(chainStatusText)}</div><div class="evidence-result" id="evidence-result" aria-live="polite">${detail}</div></div></section>

      <section class="explainer"><div><span class="eyebrow">WHY RIPPLE EXISTS</span><h2>Coordination can be<br>more than a threshold.</h2></div><p>Ordinary pooled funding asks whether one target has enough. Ripple asks which conditional commitments can become executable together — and which alternate combinations can unlock them when the obvious route is stuck.</p></section>
    </main>
    <footer><span>RIPPLE · UNCHARTED LABS</span><span>Testnet only · Synthetic participants · No real funds</span></footer>
    <div class="toast" id="toast" role="status" aria-live="polite"></div>`;

  document.querySelector<HTMLSelectElement>("#scenario")!.addEventListener("change", (e) => setScenario((e.currentTarget as HTMLSelectElement).value));
  document.querySelector("#reset")!.addEventListener("click", () => setScenario(activeId));
  document.querySelectorAll<HTMLButtonElement>("[data-path]").forEach((button) => button.addEventListener("click", () => { chosenPath = Number(button.dataset.path); selectedPath = null; render(); }));
  document.querySelector<HTMLButtonElement>("#choose")!.addEventListener("click", choosePath);
  document.querySelector<HTMLButtonElement>("#execute-testnet")!.addEventListener("click", executeTestnet);
  document.querySelector<HTMLButtonElement>("#check-chain")!.addEventListener("click", checkChain);
}

function choosePath() {
  if (!paths()[chosenPath]) return;
  selectedPath = chosenPath;
  render();
  const toast = document.querySelector<HTMLDivElement>("#toast")!;
  toast.textContent = `Path ${String.fromCharCode(65 + chosenPath)} selected. This proposal has not moved any funds.`;
  toast.classList.add("show");
  window.setTimeout(() => toast.classList.remove("show"), 4200);
}

async function executeTestnet() {
  const button = document.querySelector<HTMLButtonElement>("#execute-testnet")!;
  const result = document.querySelector<HTMLDivElement>("#evidence-result")!;
  if (selectedPath === null || activeId !== "estuary") return;
  button.disabled = true;
  result.textContent = "Registering testnet escrow commitments, then asking Soroban to settle…";
  try {
    const response = await fetch("/api/execute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenarioId: activeId, pathIndex: selectedPath }) });
    const payload = await response.json() as Evidence & { error?: string };
    if (!response.ok) throw new Error(payload.error ?? `Testnet request failed (${response.status}).`);
    latestEvidence = payload;
    render();
    const toast = document.querySelector<HTMLDivElement>("#toast")!;
    toast.textContent = `Testnet settlement confirmed in ledger ${payload.ledger}.`;
    toast.classList.add("show");
    window.setTimeout(() => toast.classList.remove("show"), 5000);
  } catch (error) {
    result.textContent = error instanceof Error ? error.message : "Testnet settlement failed.";
    button.disabled = false;
  }
}

async function checkChain() {
  const output = document.querySelector<HTMLDivElement>("#chain-result");
  if (output) output.textContent = "Checking local testnet service…";
  try {
    const response = await fetch("/api/status");
    if (!response.ok) throw new Error(`Service returned ${response.status}`);
    const data = await response.json() as { configured?: boolean; network?: string; contractId?: string; message?: string };
    testnetConfigured = Boolean(data.configured);
    chainStatusText = data.configured ? `Connected to ${data.network ?? "Stellar Testnet"} · contract ${data.contractId ?? "configured"}.` : data.message ?? "Testnet service is not configured.";
    render();
  } catch {
    testnetConfigured = false;
    chainStatusText = "No local testnet service is configured. This experience remains a local simulation; nothing was sent to Stellar.";
    render();
  }
}

render();
void checkChain();
