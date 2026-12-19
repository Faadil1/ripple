// Ripple Phase 4C testnet service and qualification runner. Stellar Testnet only.
//
//   npm run testnet:setup     fresh synthetic identities (Friendbot), build, deploy a NEW contract
//   npm run testnet:qualify   execute both canonical paths, an incompatible coalition, refunds;
//                             writes public evidence to evidence/<phase>/
//   npm run judge             build the UI and serve it with a loopback-only execution service
//
// Secret keys live only in ignored .local-state/<phase>/testnet.json (mode 0600). The
// browser never receives a key. The HTTP service binds to 127.0.0.1 only and enforces
// request validation, a single in-flight execution, per-client and daily budgets.

import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address, BASE_FEE, Contract, Keypair, Networks, Operation, SorobanDataBuilder,
  TransactionBuilder, authorizeEntry, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { Client as SorobanClient, KeypairSigner } from "@stellar/stellar-sdk/contract";
import {
  canonicalize, conditionTerms, describeCondition, discover, poolOf, verifyCoalition,
  type Commitment, type Condition, type Node,
} from "../src/core/mechanism";
import { SETTLE_DOMAIN, settlementDigest, type BoundTerms } from "../src/core/ids";
import {
  C_VARIANTS, NATIVE_SAC_TESTNET, PARTY_LABELS, ROLES, STROOPS_PER_UNIT, buildScenario, hiddenCooperationSpecs,
  type BuiltScenario, type Letter, type Role,
} from "../src/core/scenario";
import { referenceLegacyV1Digest } from "../src/core/independent-xdr";
import type { ExecutionConfig, ExecutionEvidence, PreparedRun, ServiceStatus } from "../src/api-types";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Deployment generation. Each phase keeps its own state and evidence; earlier ones are never touched. */
const PHASE = process.env.RIPPLE_PHASE ?? "phase4d";
if (!/^phase[0-9][a-z]$/.test(PHASE)) throw new Error("RIPPLE_PHASE must look like phase4d.");
const LOCAL = path.join(ROOT, ".local-state", PHASE);
const STATE_FILE = path.join(LOCAL, "testnet.json");
const EVIDENCE_DIR = path.join(ROOT, "evidence", PHASE);
const RPC_URL = process.env.RIPPLE_RPC_URL ?? "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const PORT = Number(process.env.RIPPLE_PORT ?? "4173");
const EXPIRY_SECONDS = 24n * 60n * 60n;

const LIMITS = {
  perClientPerHour: Number(process.env.RIPPLE_CLIENT_HOURLY ?? "3"),
  perDay: Number(process.env.RIPPLE_DAILY_BUDGET ?? "20"),
  pendingRuns: 20,
  runTtlMs: 10 * 60_000,
  maxBody: 4_096,
};

const SERVICE_IDS = ["deployer", "executor"] as const;
type Identity = typeof SERVICE_IDS[number] | Role;
const ALL_IDS: Identity[] = [...SERVICE_IDS, ...ROLES];

interface LocalState {
  network: "testnet";
  contractId: string;
  wasmSha256: string;
  wasmBytes: number;
  uploadTransaction: string;
  deployTransaction: string;
  identities: Record<Identity, string>;
  runCounter: number;
  createdAt: string;
}

const server = new rpc.Server(RPC_URL, { allowHttp: false, timeout: 30_000 });
let state: LocalState | null = null;
let client: SorobanClient & Record<string, any>;

const kp = (name: Identity) => Keypair.fromSecret(state!.identities[name]);
const pub = (name: Identity) => kp(name).publicKey();
const signer = (name: Identity) => new KeypairSigner(kp(name), PASSPHRASE);
const hexBuf = (h: string) => Buffer.from(h, "hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function jsonSafe(v: any): any {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

async function persist(): Promise<void> {
  await mkdir(LOCAL, { recursive: true, mode: 0o700 });
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  await chmod(STATE_FILE, 0o600);
}

async function load(): Promise<boolean> {
  if (!existsSync(STATE_FILE)) return false;
  state = JSON.parse(await readFile(STATE_FILE, "utf8")) as LocalState;
  const wasm = await readFile(path.join(LOCAL, "ripple_escrow.wasm"));
  client = await SorobanClient.fromWasm(wasm, {
    contractId: state.contractId, networkPassphrase: PASSPHRASE, rpcUrl: RPC_URL,
    publicKey: pub("executor"), signTransaction: signer("executor"),
  }) as any;
  return true;
}

// ---------------------------------------------------------------------------
// Network helpers

async function friendbot(address: string): Promise<void> {
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(address)}`);
  if (!res.ok) throw new Error(`Friendbot could not fund ${address} (${res.status}): ${(await res.text()).slice(0, 200)}`);
}

async function waitFor(hash: string, timeoutMs = 90_000): Promise<rpc.Api.GetTransactionResponse> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await server.getTransaction(hash);
    if (r.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return r;
    await sleep(1_500);
  }
  throw new Error(`Timed out waiting for ${hash}.`);
}

async function submitOp(source: Keypair, op: xdr.Operation) {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(60).build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`Submission rejected: ${sent.errorResult?.toXDR("base64")}`);
  const r = await waitFor(sent.hash);
  if (r.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${sent.hash} failed.`);
  return r as rpc.Api.GetSuccessfulTransactionResponse;
}

/** Testnet ledger close time (seconds) from Horizon's latest closed ledger. */
async function ledgerTime(): Promise<bigint> {
  const res = await fetch(`${HORIZON_URL}/ledgers?order=desc&limit=1`);
  const body = await res.json() as { _embedded?: { records?: { closed_at?: string }[] } };
  const t = body._embedded?.records?.[0]?.closed_at;
  if (!t) throw new Error("Could not read testnet ledger time.");
  return BigInt(Math.floor(Date.parse(t) / 1000));
}

async function simulateRead(contract: string, fn: string, args: xdr.ScVal[]): Promise<any> {
  const account = await server.getAccount(pub("executor"));
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contract).call(fn, ...args)).setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} simulation failed: ${sim.error}`);
  return sim.result?.retval ? scValToNative(sim.result.retval) : undefined;
}

const balance = async (address: string) => String(await simulateRead(NATIVE_SAC_TESTNET, "balance", [Address.fromString(address).toScVal()]));

async function onChain(id: string): Promise<any> {
  return simulateRead(state!.contractId, "get_commitment", [xdr.ScVal.scvBytes(hexBuf(id))]);
}

function decodeEvents(info: rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse): unknown[] {
  const out: unknown[] = [];
  for (const ev of (info as any).events?.contractEventsXdr?.flat() ?? []) {
    try {
      const body = ev.body.v0 ?? ev.body.value;
      out.push(jsonSafe({
        contract: ev.contractId ? Address.contract(ev.contractId.toBytes ? ev.contractId.toBytes() : ev.contractId).toString() : null,
        topics: body.topics.map((t: xdr.ScVal) => scValToNative(t)),
        data: scValToNative(body.data),
      }));
    } catch (e) { out.push({ undecoded: String(e) }); }
  }
  return out;
}

function resources(info: any): unknown {
  const out: Record<string, unknown> = {};
  try {
    const data = info.envelopeXdr.v1.tx.ext.sorobanData;
    const r = data.resources;
    out.declared = { instructions: r.instructions, diskReadBytes: r.diskReadBytes, writeBytes: r.writeBytes };
    out.resourceFeeStroops = String(data.resourceFee);
  } catch { /* not a soroban envelope */ }
  try { out.feeChargedStroops = String(info.resultXdr.feeCharged); } catch { /* ignore */ }
  const metrics: Record<string, string> = {};
  for (const ev of info.diagnosticEventsXdr ?? []) {
    try {
      const body = ev.event.body.v0 ?? ev.event.body.value;
      const topics = body.topics.map((t: xdr.ScVal) => scValToNative(t));
      if (topics[0] === "core_metrics") metrics[String(topics[1])] = String(scValToNative(body.data));
    } catch { /* ignore */ }
  }
  if (Object.keys(metrics).length) out.coreMetrics = metrics;
  return out;
}

// ---------------------------------------------------------------------------
// Contract calls (each signed by the party whose authority the contract requires)

function toContractNodes(c: Condition): unknown[] {
  return c.map((n: Node) => {
    switch (n.kind) {
      case "always": return { tag: "Always", values: undefined };
      case "requires": return { tag: "Requires", values: [hexBuf(n.id)] };
      case "funding": return { tag: "Funding", values: [{ recipient: n.recipient, asset: n.asset, min_amount: n.minAmount, measure: { tag: n.measure === "gross" ? "Gross" : "Net", values: undefined } }] };
      case "all": return { tag: "All", values: [n.children] };
      case "any": return { tag: "Any", values: [n.children] };
    }
  });
}

/** The digest argument of each authorisation entry a simulation asks owners to sign. */
function requestedDigests(entries: xdr.SorobanAuthorizationEntry[]): string[] {
  return entries.map((e: any) => {
    const arg = e.rootInvocation?.function?.contractFn?.args?.[0];
    return arg ? Buffer.from(scValToNative(arg)).toString("hex") : "";
  });
}

async function invoke(method: string, args: Record<string, unknown>, authBy: Identity[], expectDigest?: string): Promise<{ hash: string; info: rpc.Api.GetSuccessfulTransactionResponse; result: any; requested?: string[] }> {
  const tx = await client[method](args, { publicKey: pub("executor"), signTransaction: signer("executor") });
  let requested: string[] | undefined;
  if (expectDigest !== undefined) {
    // Never sign anything but the prepared, independently verified digest.
    requested = requestedDigests(tx.simulationData.result.auth);
    if (!requested.length || requested.some((d) => d !== expectDigest)) {
      throw new Error(`Refusing to sign: the transaction asks owners to authorise ${requested.join(", ") || "nothing"}, but the prepared digest is ${expectDigest}.`);
    }
  }
  const need = new Set(tx.needsNonInvokerSigningBy());
  for (const who of authBy) {
    if (!need.has(pub(who))) continue;
    await tx.signAuthEntries({ address: pub(who), signAuthEntry: signer(who) });
  }
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash ?? "";
  const info = await waitFor(hash);
  if (info.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${method} transaction ${hash} failed.`);
  return { hash, info: info as rpc.Api.GetSuccessfulTransactionResponse, result: sent.result, requested };
}

/** Status tag of a commitment read back through scValToNative (unit enum variants decode as ["Tag"]). */
const statusTag = (c: any): string | undefined => (Array.isArray(c?.status) ? String(c.status[0]) : c?.status?.tag);

/** Engine-form condition from its on-chain native decoding, for exact comparison. */
function nativeCondition(nodes: any[]): Node[] {
  return nodes.map(([tag, value]: [string, any]) => {
    switch (tag) {
      case "Always": return { kind: "always" } as Node;
      case "Requires": return { kind: "requires", id: Buffer.from(value).toString("hex") } as Node;
      case "Funding": {
        const f = value;
        return { kind: "funding", recipient: f.recipient, asset: f.asset, minAmount: BigInt(f.min_amount), measure: String(f.measure[0]).toLowerCase() } as Node;
      }
      case "All": return { kind: "all", children: value.map(Number) } as Node;
      case "Any": return { kind: "any", children: value.map(Number) } as Node;
      default: throw new Error(`Unknown condition node ${tag}.`);
    }
  });
}

const unwrap = (r: any) => (r && typeof r === "object" && "unwrap" in r ? r.unwrap() : r);

async function createGroup(s: BuiltScenario, nonce: bigint): Promise<string> {
  const r = await invoke("create_group", {
    creator: s.group.creator, nonce, asset: s.group.asset, participants: s.group.participants, recipients: s.group.recipients,
  }, ["coordinator"]);
  const id = Buffer.from(unwrap(r.result)).toString("hex");
  if (id !== s.group.id) throw new Error(`Group ID mismatch: contract ${id}, engine ${s.group.id}.`);
  return r.hash;
}

async function register(s: BuiltScenario, c: Commitment): Promise<string> {
  const role = s.roleOf.get(c.owner)!;
  const r = await invoke("register", {
    owner: c.owner, group: hexBuf(c.group), beneficiary: c.beneficiary, amount: c.amount,
    expires_at: c.expiresAt, nonce: c.nonce, condition: toContractNodes(c.condition),
  }, [role]);
  const id = Buffer.from(unwrap(r.result)).toString("hex");
  if (id !== c.id) throw new Error(`Commitment ID mismatch: contract ${id}, engine ${c.id}.`);
  return r.hash;
}

// ---------------------------------------------------------------------------
// Runs

interface Run {
  runId: string;
  config: ExecutionConfig;
  scenario: BuiltScenario;
  groupNonce: bigint;
  letters: string;
  coalition: string[];
  digest: string;
  createdAt: number;
  ledgerTime: bigint;
}
const runs = new Map<string, Run>();

const LETTERS: Letter[] = ["A", "B", "C", "D", "E", "F"];

export function validateConfig(raw: unknown): ExecutionConfig {
  if (!raw || typeof raw !== "object") throw new Error("config must be an object.");
  const c = raw as Record<string, unknown>;
  const keys = Object.keys(c).sort().join();
  if (keys !== "amended,cVariant,removed") throw new Error("config must have exactly cVariant, removed, amended.");
  if (typeof c.cVariant !== "string" || !Object.hasOwn(C_VARIANTS, c.cVariant)) throw new Error("Unknown condition variant.");
  if (!Array.isArray(c.removed) || c.removed.length > 6 || c.removed.some((l) => !LETTERS.includes(l)) || new Set(c.removed).size !== c.removed.length) throw new Error("removed must list distinct letters A-F.");
  if (!c.amended || typeof c.amended !== "object" || Array.isArray(c.amended)) throw new Error("amended must be an object.");
  for (const [k, v] of Object.entries(c.amended)) {
    if (!["D", "E", "F"].includes(k) || !Number.isInteger(v) || (v as number) < 1 || (v as number) > 99) throw new Error("amended accepts D, E, F with integer units 1-99.");
  }
  return { cVariant: c.cVariant, removed: c.removed as Letter[], amended: c.amended as ExecutionConfig["amended"] };
}

function scenarioFor(config: ExecutionConfig, groupNonce: bigint, expiresAt: bigint): BuiltScenario {
  const ids = Object.fromEntries(ROLES.map((r) => [r, pub(r)])) as Record<Role, string>;
  const specs = hiddenCooperationSpecs().map((s) => s.letter === "C" ? { ...s, requires: C_VARIANTS[config.cVariant].spec } : s);
  const amended = Object.fromEntries(Object.entries(config.amended).map(([k, v]) => [k, BigInt(v!)]));
  return buildScenario({ identities: ids, groupNonce, expiresAt, unitScale: STROOPS_PER_UNIT, specs, removed: new Set(config.removed), amendedUnits: amended });
}

/** (id, condition) consent terms, in the given (canonical) order. */
const boundTerms = (pool: ReadonlyMap<string, Commitment>, ids: string[]): BoundTerms[] => ids.map((id) => ({ id, condition: pool.get(id)!.condition }));

const lettersOf = (s: BuiltScenario, ids: string[]) => ids.map((id) => s.letterOf.get(id)!).sort().join("");

export async function prepare(config: ExecutionConfig, letters: string): Promise<PreparedRun> {
  if (!/^[A-F]{0,6}$/.test(letters)) throw new Error("letters must name the additions, e.g. D or EF.");
  for (const [k, r] of runs) if (Date.now() - r.createdAt > LIMITS.runTtlMs) runs.delete(k);
  if (runs.size >= LIMITS.pendingRuns) throw new Error("Too many prepared runs pending. Try again in a few minutes.");
  const now = await ledgerTime();
  const groupNonce = BigInt(Date.now()) * 1_000n + BigInt(randomBytes(2).readUInt16BE() % 1000);
  const s = scenarioFor(config, groupNonce, now + EXPIRY_SECONDS);
  const targets = (["A", "B", "C"] as Letter[]).filter((l) => !config.removed.includes(l)).map((l) => s.idOf[l]);
  const d = discover(poolOf(s.commitments), targets, now);
  if (d.status !== "ok") throw new Error(`Discovery did not complete: ${d.status}.`);
  const proposals = d.proposals.map((p) => ({ letters: lettersOf(s, p.additions), coalition: p.coalition }));
  const chosen = d.proposals.find((p) => lettersOf(s, p.additions) === letters);
  if (!chosen) throw new Error(`No discovered path adds exactly ${letters || "nothing"} under this configuration.`);
  const runId = randomBytes(12).toString("hex");
  const byIdPrep = poolOf(s.commitments);
  const digest = settlementDigest(state!.contractId, s.group.id, boundTerms(byIdPrep, chosen.coalition));
  runs.set(runId, { runId, config, scenario: s, groupNonce, letters, coalition: chosen.coalition, digest, createdAt: Date.now(), ledgerTime: now });
  const byId = poolOf(s.commitments);
  return {
    runId, groupId: s.group.id, expiresAt: String(now + EXPIRY_SECONDS), ledgerTime: String(now), proposals,
    selected: {
      letters, coalition: chosen.coalition, digest, digestVersion: SETTLE_DOMAIN,
      members: chosen.coalition.map((id) => {
        const c = byId.get(id)!;
        return {
          letter: s.letterOf.get(id)!, id, owner: c.owner, beneficiary: c.beneficiary, amountStroops: String(c.amount), status: c.status,
          condition: describeCondition(c.condition, (x) => s.letterOf.get(x) ?? x.slice(0, 8)),
          conditionTerms: conditionTerms(c.condition, (x) => s.letterOf.get(x)),
        };
      }),
    },
  };
}

function label(s: BuiltScenario, address: string): string {
  if (address === state!.contractId) return "Escrow contract";
  const r = s.roleOf.get(address);
  return r ? PARTY_LABELS[r] : address;
}

/** Register the group and every member of the run's coalition, then settle exactly it. */
export async function execute(runId: string, coalition: string[]): Promise<ExecutionEvidence> {
  const run = runs.get(runId);
  if (!run) throw new Error("Unknown or expired run. Prepare again.");
  if (JSON.stringify(coalition) !== JSON.stringify(run.coalition)) throw new Error("The coalition does not match the prepared run exactly.");
  runs.delete(runId);
  const s = run.scenario;
  const pool = poolOf(s.commitments);
  state!.runCounter++;
  await persist();

  const groupTransactionHash = await createGroup(s, run.groupNonce);
  const registrationHashes: Record<string, string> = {};
  // Existing commitments first (A, B, C), then the selected additions.
  const order = [...coalition].sort((x, y) => s.letterOf.get(x)!.localeCompare(s.letterOf.get(y)!));
  for (const id of order) registrationHashes[s.letterOf.get(id)!] = await register(s, pool.get(id)!);

  // Validate the exact coalition against current on-chain state before anyone signs.
  const now = await ledgerTime();
  const live = new Map<string, Commitment>();
  for (const id of coalition) {
    const c = await onChain(id);
    const local = pool.get(id)!;
    const same = c && statusTag(c) === "Escrowed" && Buffer.from(c.id).toString("hex") === id && Buffer.from(c.group).toString("hex") === local.group
      && c.owner === local.owner && c.beneficiary === local.beneficiary && c.asset === local.asset && BigInt(c.amount) === local.amount
      && BigInt(c.expires_at) === local.expiresAt && BigInt(c.nonce) === local.nonce
      && JSON.stringify(jsonSafe(nativeCondition(c.condition))) === JSON.stringify(jsonSafe(local.condition));
    if (!same) {
      throw new Error(`On-chain commitment ${id} does not match the prepared terms.`);
    }
    // The condition used below is the one read from the contract, not the local copy.
    live.set(id, { ...local, condition: nativeCondition(c.condition), status: "escrowed" });
  }
  const verdict = verifyCoalition(live, coalition, now, "contract");
  if (!verdict.ok) throw new Error(`Pre-settlement check failed: error ${verdict.error}.`);

  // Consent integrity: reconstruct the digest from the registered conditions and ask the
  // contract for its own; all must equal what was prepared, or nobody signs.
  const fromRegisteredTerms = settlementDigest(state!.contractId, s.group.id, boundTerms(live, coalition));
  const contractView = Buffer.from(await simulateRead(state!.contractId, "settlement_digest", [xdr.ScVal.scvVec(coalition.map((id) => xdr.ScVal.scvBytes(hexBuf(id))))])).toString("hex");
  if (fromRegisteredTerms !== run.digest || contractView !== run.digest) {
    throw new Error(`Registered terms do not match the prepared terms: prepared ${run.digest}, registered ${fromRegisteredTerms}, contract ${contractView}. Nothing was signed.`);
  }

  const parties = [...new Set(s.commitments.flatMap((c) => [c.owner, c.beneficiary])), state!.contractId];
  const before: Record<string, string> = {};
  for (const a of parties) before[label(s, a)] = await balance(a);

  const owners = [...new Set(coalition.map((id) => s.roleOf.get(pool.get(id)!.owner)!))];
  const settled = await invoke("settle", { ids: coalition.map(hexBuf) }, owners, run.digest);

  const after: Record<string, string> = {};
  for (const a of parties) after[label(s, a)] = await balance(a);
  const statesAfter: Record<string, string> = {};
  for (const id of coalition) statesAfter[s.letterOf.get(id)!] = statusTag(await onChain(id)) ?? "missing";

  const evidence: ExecutionEvidence = {
    network: "Stellar Testnet", localSimulation: false, contractId: state!.contractId, runId, letters: run.letters,
    coalition, digest: run.digest,
    digestCheck: { prepared: run.digest, fromRegisteredTerms, contractView, requestedInAuthEntries: settled.requested ?? [] },
    groupId: s.group.id, groupTransactionHash, registrationHashes,
    settlementHash: settled.hash, settlementUrl: `https://stellar.expert/explorer/testnet/tx/${settled.hash}`,
    ledger: settled.info.ledger, returnValueStroops: String(unwrap(settled.result)),
    transfers: coalition.map((id) => { const c = pool.get(id)!; return { letter: s.letterOf.get(id)!, id, from: label(s, c.owner), to: label(s, c.beneficiary), amountStroops: String(c.amount) }; }),
    balancesBeforeSettlementStroops: before, balancesAfterStroops: after, statesAfter,
    events: decodeEvents(settled.info), resources: resources(settled.info),
  };
  await mkdir(path.join(LOCAL, "runs"), { recursive: true, mode: 0o700 });
  await writeFile(path.join(LOCAL, "runs", `${runId}.json`), JSON.stringify({ ...evidence, terms: jsonSafe(coalition.map((id) => pool.get(id))) }, null, 2) + "\n", { mode: 0o600 });
  return evidence;
}

// ---------------------------------------------------------------------------
// Setup and qualification

async function setup(): Promise<void> {
  if (existsSync(STATE_FILE)) throw new Error(`Phase 4C testnet setup already exists at ${STATE_FILE}. Delete it deliberately to redeploy.`);
  await mkdir(LOCAL, { recursive: true, mode: 0o700 });
  let wasm: Buffer;
  if (process.env.RIPPLE_WASM) {
    wasm = await readFile(process.env.RIPPLE_WASM);
  } else {
    const out = path.join(LOCAL, "build");
    execFileSync(process.env.STELLAR_CLI ?? "stellar", ["contract", "build", "--manifest-path", path.join(ROOT, "contract/Cargo.toml"), "--locked", "--out-dir", out], { cwd: ROOT, stdio: "inherit" });
    wasm = await readFile(path.join(out, "ripple_escrow.wasm"));
  }
  const wasmHash = createHash("sha256").update(wasm).digest();
  await writeFile(path.join(LOCAL, "ripple_escrow.wasm"), wasm, { mode: 0o600 });
  const identities = Object.fromEntries(ALL_IDS.map((n) => [n, Keypair.random().secret()])) as Record<Identity, string>;
  state = { network: "testnet", contractId: "", wasmSha256: wasmHash.toString("hex"), wasmBytes: wasm.length, uploadTransaction: "", deployTransaction: "", identities, runCounter: 0, createdAt: new Date().toISOString() };
  await persist();
  for (const n of ALL_IDS) {
    console.log(`Funding fresh synthetic ${n} identity with Friendbot…`);
    await friendbot(pub(n));
    await sleep(300);
  }
  const upload = await submitOp(kp("deployer"), Operation.uploadContractWasm({ wasm }));
  const deploy = await submitOp(kp("deployer"), Operation.createCustomContract({ address: Address.fromString(pub("deployer")), wasmHash, salt: randomBytes(32) }));
  state.contractId = Address.fromScVal(deploy.returnValue!).toString();
  state.uploadTransaction = upload.txHash;
  state.deployTransaction = deploy.txHash;
  await persist();
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await writeFile(path.join(EVIDENCE_DIR, "deployment.json"), JSON.stringify({
    network: "Stellar Testnet", contractId: state.contractId, wasmSha256: state.wasmSha256, wasmBytes: state.wasmBytes,
    wasmUploadTransaction: upload.txHash, contractDeploymentTransaction: deploy.txHash, deployedAt: state.createdAt,
    syntheticIdentities: Object.fromEntries(ALL_IDS.map((n) => [n, pub(n)])),
    note: "All identities are fresh synthetic testnet accounts funded by Friendbot. Secret keys are not published.",
  }, null, 2) + "\n");
  console.log(`Deployed ${state.contractId} (wasm sha256 ${state.wasmSha256}).`);
}

/** Submit a settle that the contract will reject, with an explicit footprint, to obtain a failed transaction. */
type FailedAttempt = { simulation: string; hash?: string; status?: string; resultXdr?: string; submission?: string; contractError?: string };

/** The contract error reported in a failed transaction's diagnostic events, e.g. "Error(Contract, #13)". */
function contractErrorOf(r: any): string | undefined {
  for (const ev of r.diagnosticEventsXdr ?? []) {
    try {
      const body = ev.event.body.v0 ?? ev.event.body.value;
      for (const t of body.topics) {
        if (t.type !== "scvError") continue;
        if (t.error?.type === "sceContract") return `Error(Contract, #${t.error.contractCode})`;
        const code = t.error?.code;
        return `Error(${String(t.error?.type ?? "?").replace(/^sce/, "")}, ${code?.name ?? code?.type ?? String(code)})`;
      }
    } catch { /* keep looking */ }
  }
  return undefined;
}

async function submitFailingSettle(ids: string[]): Promise<FailedAttempt> {
  const out: FailedAttempt = { simulation: "" };
  {
    // Plain simulation of the same call: the RPC reports the contract error without a ledger change.
    const account = await server.getAccount(pub("executor"));
    const probe = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(new Contract(state!.contractId).call("settle", xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvBytes(hexBuf(id)))))).setTimeout(30).build();
    const sim = await server.simulateTransaction(probe);
    out.simulation = rpc.Api.isSimulationError(sim) ? String(sim.error).split("\n")[0].slice(0, 300) : "unexpected: simulation succeeded";
  }
  const contract = Address.fromString(state!.contractId).toScAddress();
  const keys = [
    xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract, key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent })),
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: hexBuf(state!.wasmSha256) })),
    ...ids.map((id) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract, key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Commitment"), xdr.ScVal.scvBytes(hexBuf(id))]), durability: xdr.ContractDataDurability.persistent,
    }))),
  ];
  const data = new SorobanDataBuilder().setReadOnly(keys).setResources(20_000_000, 60_000, 0).setResourceFee(3_000_000).build();
  const account = await server.getAccount(pub("executor"));
  const tx = new TransactionBuilder(account, { fee: "3100000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: state!.contractId, function: "settle", args: [xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvBytes(hexBuf(id))))] }))
    .setSorobanData(data).setTimeout(60).build();
  tx.sign(kp("executor"));
  const sent = await server.sendTransaction(tx);
  out.submission = sent.status;
  if (sent.status === "ERROR") { out.resultXdr = sent.errorResult?.toXDR("base64"); return out; }
  out.hash = sent.hash;
  const r = await waitFor(sent.hash);
  out.status = r.status;
  out.resultXdr = (r as any).resultXdr?.toXDR("base64");
  out.contractError = contractErrorOf(r);
  return out;
}


/**
 * Submit a settle in which every owner has genuinely signed an authorisation entry, but
 * for `forgedDigest` instead of the digest the contract computes. The entries are taken
 * from a real simulation and only their digest argument is replaced before signing.
 */
async function submitForgedConsent(ids: string[], owners: Identity[], forgedDigest: string): Promise<{ hash: string; status: string; hostError?: string; signedDigests: string[] }> {
  const account = await server.getAccount(pub("executor"));
  const args = [xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvBytes(hexBuf(id))))];
  const probe = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: state!.contractId, function: "settle", args })).setTimeout(60).build();
  const sim = await server.simulateTransaction(probe);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`settle simulation failed: ${sim.error}`);
  const validUntil = sim.latestLedger + 100;
  const byAddress = new Map(owners.map((o) => [pub(o), o]));
  const signed: xdr.SorobanAuthorizationEntry[] = [];
  for (const e of sim.result!.auth as any[]) {
    const fn = e.rootInvocation.function.contractFn;
    const forged = new xdr.SorobanAuthorizationEntry({
      credentials: e.credentials,
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
          contractAddress: fn.contractAddress, functionName: fn.functionName, args: [xdr.ScVal.scvBytes(hexBuf(forgedDigest))],
        })),
        subInvocations: e.rootInvocation.subInvocations,
      }),
    } as any);
    const cred = e.credentials.address ?? e.credentials.addressV2 ?? e.credentials.value;
    if (!cred?.address) throw new Error(`Unexpected credentials shape: ${Object.keys(e.credentials ?? {}).join(",")} / ${e.credentials?.type}`);
    const who = byAddress.get(Address.fromScAddress(cred.address).toString());
    if (!who) throw new Error("Simulation requested an unexpected signer.");
    signed.push(await authorizeEntry(forged as any, kp(who), validUntil, PASSPHRASE));
  }
  const base = sim.transactionData.build() as any;
  const r = base.resources;
  const data = new SorobanDataBuilder(base)
    .setResources(Math.ceil(Number(r.instructions) * 1.5), Number(r.diskReadBytes), Number(r.writeBytes))
    .setResourceFee(BigInt(base.resourceFee) * 2n).build();
  const fresh = await server.getAccount(pub("executor"));
  const tx = new TransactionBuilder(fresh, { fee: String(Number(BASE_FEE) + Number(BigInt(base.resourceFee) * 2n)), networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: state!.contractId, function: "settle", args, auth: signed }))
    .setSorobanData(data).setTimeout(60).build();
  tx.sign(kp("executor"));
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`Forged-consent submission rejected before ledger: ${sent.errorResult?.toXDR("base64")}`);
  const res = await waitFor(sent.hash);
  return { hash: sent.hash, status: res.status, hostError: contractErrorOf(res), signedDigests: requestedDigests(signed) };
}

async function qualify(): Promise<void> {
  const base: ExecutionConfig = { cVariant: "original", removed: [], amended: {} };
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const results: Record<string, unknown> = {};
  // Optional step filter, e.g. `qualify forged refund`; default runs every step.
  const only = new Set(process.argv.slice(3));
  const step = (name: string) => only.size === 0 || only.has(name);
  for (const letters of step("paths") ? ["D", "EF"] : []) {
    console.log(`Qualifying path ${letters}…`);
    const p = await prepare(base, letters);
    const ev = await execute(p.runId, p.selected.coalition);
    const terms = p.selected.members;
    results[`path_${letters}`] = { prepared: p, evidence: ev, terms };
    await writeFile(path.join(EVIDENCE_DIR, `path-${letters}.json`), JSON.stringify({ prepared: p, evidence: ev }, null, 2) + "\n");
  }

  if (step("incompatible")) {
    console.log("Qualifying rejection of an incompatible coalition {A, B, C, E}…");
    const now = await ledgerTime();
    const nonce = BigInt(Date.now()) * 1_000n + 999n;
    const s = scenarioFor(base, nonce, now + EXPIRY_SECONDS);
    const pool = poolOf(s.commitments);
    const groupHash = await createGroup(s, nonce);
    const reg: Record<string, string> = {};
    for (const l of ["A", "B", "C", "E"] as Letter[]) reg[l] = await register(s, pool.get(s.idOf[l])!);
    const ids = canonicalize((["A", "B", "C", "E"] as Letter[]).map((l) => s.idOf[l]));
    const engine = verifyCoalition(new Map([...pool].map(([k, v]) => [k, { ...v, status: "escrowed" as const }])), ids, now, "contract");
    const contractBefore = await balance(state!.contractId);
    const failed = await submitFailingSettle(ids);
    const statesAfter: Record<string, string> = {};
    for (const l of ["A", "B", "C", "E"] as Letter[]) statesAfter[l] = statusTag(await onChain(s.idOf[l])) ?? "missing";
    const record = { groupId: s.group.id, groupTransactionHash: groupHash, registrationHashes: reg, coalition: ids, engineVerdict: engine, contractBalanceBeforeStroops: contractBefore, contractBalanceAfterStroops: await balance(state!.contractId), attempt: failed, statesAfter };
    results.incompatible = record;
    await writeFile(path.join(EVIDENCE_DIR, "incompatible-ABCE.json"), JSON.stringify(record, null, 2) + "\n");
    // Owner withdrawal (before expiry) returns each escrow to its owner.
    const withdrawals: Record<string, string> = {};
    for (const l of ["A", "B", "C", "E"] as Letter[]) withdrawals[l] = (await invoke("refund", { id: hexBuf(s.idOf[l]) }, [s.roleOf.get(pool.get(s.idOf[l])!.owner)!])).hash;
    await writeFile(path.join(EVIDENCE_DIR, "incompatible-ABCE.json"), JSON.stringify({ ...record, withdrawals }, null, 2) + "\n");
  }

  if (step("forged")) {
    console.log("Qualifying rejection of consent signed for different conditional terms…");
    const now = await ledgerTime();
    const nonce = BigInt(Date.now()) * 1_000n + 997n;
    const s = scenarioFor(base, nonce, now + EXPIRY_SECONDS);
    const pool = poolOf(s.commitments);
    const letters: Letter[] = ["A", "B", "C", "D"];
    const groupHash = await createGroup(s, nonce);
    const reg: Record<string, string> = {};
    for (const l of letters) reg[l] = await register(s, pool.get(s.idOf[l])!);
    const ids = canonicalize(letters.map((l) => s.idOf[l]));
    const owners = [...new Set(ids.map((id) => s.roleOf.get(pool.get(id)!.owner)!))];
    const correct = settlementDigest(state!.contractId, s.group.id, boundTerms(pool, ids));
    // Same coalition IDs, but C's condition as in the "D OR E OR F" variant: payment IDs
    // are identical, the conditional terms are not.
    const variant = poolOf(scenarioFor({ ...base, cVariant: "any_one" }, nonce, now + EXPIRY_SECONDS).commitments);
    if (variant.get(s.idOf.C)?.id !== s.idOf.C) throw new Error("variant changed C's payment ID");
    const wrongCondition = settlementDigest(state!.contractId, s.group.id, ids.map((id) => ({ id, condition: (id === s.idOf.C ? variant : pool).get(id)!.condition })));
    const legacyV1 = referenceLegacyV1Digest(state!.contractId, s.group.id, ids);
    const contractView = Buffer.from(await simulateRead(state!.contractId, "settlement_digest", [xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvBytes(hexBuf(id))))])).toString("hex");
    const parties = [...new Set(letters.flatMap((l) => [pool.get(s.idOf[l])!.owner, pool.get(s.idOf[l])!.beneficiary])), state!.contractId];
    const snapshot = async () => { const b: Record<string, string> = {}; for (const a of parties) b[label(s, a)] = await balance(a); return b; };
    const states = async () => { const o: Record<string, string> = {}; for (const l of letters) o[l] = statusTag(await onChain(s.idOf[l])) ?? "missing"; return o; };
    const before = await snapshot();
    const attemptWrongCondition = await submitForgedConsent(ids, owners, wrongCondition);
    const attemptLegacyV1 = await submitForgedConsent(ids, owners, legacyV1);
    const afterForged = await snapshot();
    const statesAfterForged = await states();
    const ok = await invoke("settle", { ids: ids.map(hexBuf) }, owners, correct);
    const record = {
      groupId: s.group.id, groupTransactionHash: groupHash, registrationHashes: reg, coalition: ids,
      terms: Object.fromEntries(letters.map((l) => [l, conditionTerms(pool.get(s.idOf[l])!.condition, (x) => s.letterOf.get(x))])),
      digests: { correct, contractView, wrongCondition, legacyV1 },
      attemptWrongCondition, attemptLegacyV1,
      balancesBeforeStroops: before, balancesAfterForgedAttemptsStroops: afterForged, statesAfterForgedAttempts: statesAfterForged,
      correctSettlement: { hash: ok.hash, ledger: ok.info.ledger, returnValueStroops: String(unwrap(ok.result)), requestedInAuthEntries: ok.requested },
      balancesAfterCorrectSettlementStroops: await snapshot(), statesAfterCorrectSettlement: await states(),
    };
    results.forgedConsent = record;
    await writeFile(path.join(EVIDENCE_DIR, "forged-consent.json"), JSON.stringify(jsonSafe(record), null, 2) + "\n");
  }

  if (step("refund")) {
    console.log("Qualifying expiry refund…");
    const now = await ledgerTime();
    const nonce = BigInt(Date.now()) * 1_000n + 998n;
    const s = scenarioFor(base, nonce, now + 60n);
    const pool = poolOf(s.commitments);
    const groupHash = await createGroup(s, nonce);
    const d = pool.get(s.idOf.D)!;
    const regHash = await register(s, d);
    const ownerEscrowed = await balance(d.owner);
    let early = "";
    try { await client.refund({ id: hexBuf(d.id) }, { publicKey: pub("executor") }).then((t: any) => t.signAndSend()); early = "unexpected success"; }
    catch (e) { early = String(e instanceof Error ? e.message : e).slice(0, 400); }
    while ((await ledgerTime()) < d.expiresAt + 2n) await sleep(3_000);
    const r = await invoke("refund", { id: hexBuf(d.id) }, []);
    const record = { groupId: s.group.id, groupTransactionHash: groupHash, commitmentId: d.id, registrationHash: regHash, expiresAt: String(d.expiresAt), earlyRefundByNonOwner: early, refundHash: r.hash, ledger: r.info.ledger, ownerWhileEscrowedStroops: ownerEscrowed, ownerAfterRefundStroops: await balance(d.owner), state: statusTag(await onChain(d.id)), events: decodeEvents(r.info) };
    results.refund = record;
    await writeFile(path.join(EVIDENCE_DIR, "refund.json"), JSON.stringify(record, null, 2) + "\n");
  }
  console.log(JSON.stringify(jsonSafe(results), null, 2).slice(0, 4000));
}

// ---------------------------------------------------------------------------
// HTTP service (loopback only)

const clientLog = new Map<string, number[]>();
let dayStart = Date.now();
let executedToday = 0;
let busy = false;

function budget() {
  if (Date.now() - dayStart > 86_400_000) { dayStart = Date.now(); executedToday = 0; }
  return { perDay: LIMITS.perDay, remainingToday: Math.max(0, LIMITS.perDay - executedToday), perClientPerHour: LIMITS.perClientPerHour, busy };
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(jsonSafe(body)));
}

async function readJson(req: IncomingMessage): Promise<any> {
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw new Error("Use application/json.");
  let body = "";
  for await (const chunk of req) { body += chunk; if (body.length > LIMITS.maxBody) throw new Error("Request too large."); }
  return JSON.parse(body || "{}");
}

async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (!url.pathname.startsWith("/api/")) return false;
  const allowedHosts = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  if (!allowedHosts.includes(req.headers.host ?? "")) { send(res, 421, { error: "Unexpected Host header." }); return true; }
  const origin = req.headers.origin;
  if (origin && !allowedHosts.map((h) => `http://${h}`).includes(origin)) { send(res, 403, { error: "Cross-origin requests are refused." }); return true; }

  if (url.pathname === "/api/status" && req.method === "GET") {
    const body: ServiceStatus = state
      ? { configured: true, network: "Stellar Testnet", contractId: state.contractId, wasmSha256: state.wasmSha256, message: "Connected. Synthetic testnet identities are held by this local service.", budget: budget() }
      : { configured: false, network: "Stellar Testnet", message: "The testnet service is running but not set up. Run `npm run testnet:setup`, then `npm run judge`. Until then this page is a local simulation." };
    send(res, 200, body);
    return true;
  }
  if (!state) { send(res, 503, { error: "Testnet service not set up. Run npm run testnet:setup." }); return true; }
  try {
    if (url.pathname === "/api/prepare" && req.method === "POST") {
      const body = await readJson(req);
      if (budget().remainingToday <= 0) throw Object.assign(new Error("Daily testnet budget used up."), { status: 429 });
      send(res, 200, await prepare(validateConfig(body.config), String(body.letters ?? "")));
      return true;
    }
    if (url.pathname === "/api/execute" && req.method === "POST") {
      const body = await readJson(req);
      if (typeof body.runId !== "string" || !/^[0-9a-f]{24}$/.test(body.runId) || !Array.isArray(body.coalition) || body.coalition.length > 12 || body.coalition.some((x: unknown) => typeof x !== "string" || !/^[0-9a-f]{64}$/.test(x))) {
        throw new Error("Expected { runId, coalition: [64-hex IDs] }.");
      }
      const who = req.socket.remoteAddress ?? "unknown";
      const recent = (clientLog.get(who) ?? []).filter((t) => Date.now() - t < 3_600_000);
      if (recent.length >= LIMITS.perClientPerHour) throw Object.assign(new Error("Hourly execution limit reached for this client."), { status: 429 });
      if (budget().remainingToday <= 0) throw Object.assign(new Error("Daily testnet budget used up."), { status: 429 });
      if (busy) throw Object.assign(new Error("Another settlement is in progress. Try again shortly."), { status: 429 });
      busy = true;
      try {
        clientLog.set(who, [...recent, Date.now()]);
        executedToday++;
        send(res, 200, await execute(body.runId, body.coalition));
      } finally { busy = false; }
      return true;
    }
    send(res, 404, { error: "Unknown endpoint." });
  } catch (e) {
    send(res, (e as { status?: number }).status ?? 400, { error: e instanceof Error ? e.message : "Request failed.", localSimulation: false });
  }
  return true;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const root = path.join(ROOT, "dist");
  const urlPath = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`).pathname;
  const requested = path.resolve(root, "." + decodeURIComponent(urlPath === "/" ? "/index.html" : urlPath));
  const rel = path.relative(root, requested);
  if (rel.startsWith("..") || path.isAbsolute(rel)) { res.writeHead(400).end(); return; }
  try {
    const body = await readFile(requested);
    const ext = path.extname(requested);
    const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" }[ext] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff" }).end(body);
  } catch { res.writeHead(404).end("Not found"); }
}

async function serve() {
  const ready = await load();
  if (!ready) console.log("No Phase 4C testnet setup found. Serving the local simulation only. Run `npm run testnet:setup` to enable testnet execution.");
  const app = createServer(async (req, res) => {
    try { if (!(await handleApi(req, res))) await serveStatic(req, res); }
    catch (e) { send(res, 500, { error: e instanceof Error ? e.message : "Internal error." }); }
  });
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`Ripple: http://127.0.0.1:${PORT} (${ready ? `Stellar Testnet contract ${state!.contractId}` : "local simulation only"})`);
  });
}

const cmd = process.argv[2];
if (cmd === "setup") await setup();
else if (cmd === "serve") await serve();
else if (cmd === "qualify") { if (!(await load())) throw new Error("Run npm run testnet:setup first."); await qualify(); }
else if (cmd !== undefined) throw new Error("Usage: tools/testnet.ts setup | serve | qualify");
