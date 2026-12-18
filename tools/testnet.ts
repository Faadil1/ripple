import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Networks, Operation,
  TransactionBuilder, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { Client as SorobanClient, KeypairSigner, Spec } from "@stellar/stellar-sdk/contract";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL = path.join(ROOT, ".local-state");
const STATE_FILE = path.join(LOCAL, "testnet.json");
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const STROOPS_PER_UNIT = 100_000n;
const FRIEND_BOT = "https://friendbot.stellar.org";
const PORT = Number(process.env.RIPPLE_PORT ?? "4173");
const PARTICIPANTS = ["deployer", "executor", "residents", "makers", "direct", "safety", "inspector", "cooperative"] as const;
type ParticipantName = typeof PARTICIPANTS[number];
type Condition = { tag: "FundingRoles"; values: readonly [bigint, number] };
interface ContractApi {
  register(args: {
    id: Buffer; group: Buffer; owner: string; beneficiary: string; asset: string;
    amount: bigint; expires_at: bigint; roles: number; condition: Condition;
  }, options?: any): Promise<any>;
  settle(args: { ids: Buffer[] }, options?: any): Promise<any>;
  refund(args: { id: Buffer }, options?: any): Promise<any>;
}
interface LocalState {
  network: "testnet";
  contractId: string;
  wasmHash: string;
  scenarioCounter: number;
  identities: Record<ParticipantName, string>;
  createdAt: string;
}

const server = new rpc.Server(RPC_URL, { allowHttp: false, timeout: 30_000 });
const horizon = new Horizon.Server(HORIZON_URL);
let state: LocalState;
let wasmBytes: Buffer;
let contractSpec: Spec;
let contractClient: SorobanClient & ContractApi;

function key(name: ParticipantName): Keypair {
  return Keypair.fromSecret(state.identities[name]);
}

function jsonSafe(value: any): any {
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  return value;
}

async function persistState(): Promise<void> {
  await mkdir(LOCAL, { recursive: true, mode: 0o700 });
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  await chmod(STATE_FILE, 0o600);
}

async function loadState(): Promise<void> {
  state = JSON.parse(await readFile(STATE_FILE, "utf8")) as LocalState;
  wasmBytes = await readFile(path.join(LOCAL, "ripple_escrow.wasm"));
  contractSpec = Spec.fromWasm(wasmBytes);
  const executor = key("executor");
  const signer = new KeypairSigner(executor, PASSPHRASE);
  contractClient = await SorobanClient.fromWasm<ContractApi>(wasmBytes, {
    contractId: state.contractId,
    networkPassphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    publicKey: executor.publicKey(),
    signTransaction: signer,
    signAuthEntry: signer,
  });
}

async function friendbotFund(kp: Keypair): Promise<void> {
  const response = await fetch(`${FRIEND_BOT}/?addr=${encodeURIComponent(kp.publicKey())}`);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Friendbot could not fund ${kp.publicKey()} (${response.status}): ${detail}`);
  }
}

async function waitForTransaction(hash: string, timeoutMs = 60_000): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await server.getTransaction(hash);
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return result;
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`Testnet transaction ${hash} failed.`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  throw new Error(`Timed out waiting for testnet transaction ${hash}.`);
}

async function submitOperation(source: Keypair, operation: xdr.Operation): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const account = await server.getAccount(source.publicKey());
  const unsigned = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(operation).setTimeout(60).build();
  const prepared = await server.prepareTransaction(unsigned);
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status !== "PENDING" && sent.status !== "DUPLICATE") {
    throw new Error(`Testnet rejected transaction submission (${sent.status}).`);
  }
  return waitForTransaction(sent.hash);
}

async function setup(): Promise<void> {
  if (existsSync(STATE_FILE)) {
    const prior = JSON.parse(await readFile(STATE_FILE, "utf8")) as LocalState;
    if (prior.contractId) throw new Error(`Testnet judging setup already exists at ${STATE_FILE}. Use npm run judge.`);
  }
  await mkdir(LOCAL, { recursive: true, mode: 0o700 });
  const identities = Object.fromEntries(PARTICIPANTS.map((name) => [name, Keypair.random().secret()])) as Record<ParticipantName, string>;
  state = { network: "testnet", contractId: "", wasmHash: "", scenarioCounter: 0, identities, createdAt: new Date().toISOString() };
  await persistState();

  const outDir = path.join(LOCAL, "build");
  const stellarCommand = process.env.STELLAR_CLI ?? "stellar";
  execFileSync(stellarCommand, ["contract", "build", "--manifest-path", path.join(ROOT, "contract/Cargo.toml"), "--locked", "--out-dir", outDir], { cwd: ROOT, stdio: "inherit" });
  wasmBytes = await readFile(path.join(outDir, "ripple_escrow.wasm"));
  await writeFile(path.join(LOCAL, "ripple_escrow.wasm"), wasmBytes, { mode: 0o600 });
  await chmod(path.join(LOCAL, "ripple_escrow.wasm"), 0o600);

  for (const name of PARTICIPANTS) {
    const kp = key(name);
    console.log(`Funding isolated ${name} identity on Stellar Testnet…`);
    await friendbotFund(kp);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  const deployer = key("deployer");
  const upload = await submitOperation(deployer, Operation.uploadContractWasm({ wasm: wasmBytes }));
  const wasmHash = createHash("sha256").update(wasmBytes).digest();
  const deploy = await submitOperation(deployer, Operation.createCustomContract({
    address: Address.fromString(deployer.publicKey()), wasmHash, salt: randomBytes(32),
  }));
  if (!deploy.returnValue) throw new Error("Contract deployment returned no contract address.");
  state.contractId = Address.fromScVal(deploy.returnValue).toString();
  state.wasmHash = wasmHash.toString("hex");
  await persistState();
  await writeFile(path.join(LOCAL, "deployment.json"), JSON.stringify({
    network: "testnet", contractId: state.contractId, wasmHash: state.wasmHash,
    wasmUploadTransaction: upload.txHash, contractDeploymentTransaction: deploy.txHash,
    createdAt: state.createdAt,
  }, null, 2) + "\n", { mode: 0o600 });
  console.log(`Testnet contract deployed: ${state.contractId}`);
  console.log(`Deployment transactions: ${upload.txHash}, ${deploy.txHash}`);
  console.log("Secret keys are stored only in the ignored .local-state/testnet.json file.");
}

async function sacBalance(address: string): Promise<string> {
  const source = key("executor");
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(NATIVE_SAC).call("balance", Address.fromString(address).toScVal()))
    .setTimeout(30).build();
  const simulation = await server.simulateTransaction(tx);
  if (!("result" in simulation) || !simulation.result?.retval) throw new Error(`Could not read native asset balance${"error" in simulation ? `: ${simulation.error}` : "."}`);
  const retval = simulation.result.retval;
  if (!retval) throw new Error("Balance simulation returned no value.");
  return String(scValToNative(retval));
}

function decodeEvents(info: rpc.Api.GetSuccessfulTransactionResponse): Array<{ name: string; data: unknown; xdr: string }> {
  const events = info.events.contractEventsXdr.flat();
  const decoded: Array<{ name: string; data: unknown; xdr: string }> = [];
  for (const event of events) {
    if (!event.contractId || Address.contract(event.contractId.toBytes()).toString() !== state.contractId) continue;
    const body = event.body.v0;
    const parsed = contractSpec.parseEvent(body.topics, body.data);
    if (parsed) decoded.push({ name: parsed.name, data: jsonSafe(parsed.data), xdr: event.toXDR("base64") });
  }
  return decoded;
}

async function registerCommitment(args: {
  id: Buffer; group: Buffer; owner: Keypair; beneficiary: Keypair; amountUnits: bigint; roles: number; thresholdUnits: bigint; ttlSeconds?: number;
}): Promise<string> {
  const executor = key("executor");
  const executorSigner = new KeypairSigner(executor, PASSPHRASE);
  const ownerSigner = new KeypairSigner(args.owner, PASSPHRASE);
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + (args.ttlSeconds ?? 86_400));
  const tx = await contractClient.register({
    id: args.id,
    group: args.group,
    owner: args.owner.publicKey(),
    beneficiary: args.beneficiary.publicKey(),
    asset: NATIVE_SAC,
    amount: args.amountUnits * STROOPS_PER_UNIT,
    expires_at: expiresAt,
    roles: args.roles,
    condition: { tag: "FundingRoles", values: [args.thresholdUnits * STROOPS_PER_UNIT, 1] },
  }, { publicKey: executor.publicKey(), signTransaction: executorSigner, signAuthEntry: ownerSigner });
  await tx.signAuthEntries({ address: args.owner.publicKey(), signAuthEntry: ownerSigner });
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse.hash;
}

async function executeRefundDemo(): Promise<Record<string, unknown>> {
  const runId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const id = digestBytes(`ripple/refund/${runId}/commitment`);
  const group = digestBytes(`ripple/refund/${runId}/group`);
  const owner = key("safety");
  const beneficiary = key("cooperative");
  const ownerBefore = await sacBalance(owner.publicKey());
  const contractBefore = await sacBalance(state.contractId);
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 45);
  const registrationHash = await registerCommitment({
    id, group, owner, beneficiary, amountUnits: 1n, roles: 1, thresholdUnits: 1n, ttlSeconds: 45,
  });
  await waitForTransaction(registrationHash);
  const escrowedBalance = await sacBalance(state.contractId);
  const ownerEscrowedBalance = await sacBalance(owner.publicKey());
  await writeFile(path.join(LOCAL, `refund-${runId}-pending.json`), JSON.stringify({ network: "Stellar Testnet", contractId: state.contractId, commitmentId: id.toString("hex"), expiresAt: expiresAt.toString(), registrationTransactionHash: registrationHash }, null, 2) + "\n", { mode: 0o600 });
  while (true) {
    const ledgers = await fetch(`${HORIZON_URL}/ledgers?order=desc&limit=1`).then((response) => response.json()) as { _embedded?: { records?: Array<{ closed_at?: string }> } };
    const closedAt = ledgers._embedded?.records?.[0]?.closed_at;
    if (closedAt && BigInt(Math.floor(Date.parse(closedAt) / 1000)) > expiresAt + 2n) break;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }

  const executor = key("executor");
  const refundTx = await contractClient.refund({ id }, {
    publicKey: executor.publicKey(), signTransaction: new KeypairSigner(executor, PASSPHRASE),
  });
  const sent = await refundTx.signAndSend();
  const hash = sent.sendTransactionResponse.hash;
  const confirmed = await waitForTransaction(hash);
  const evidence = {
    network: "Stellar Testnet", operation: "expired commitment refund", contractId: state.contractId,
    assetContractId: NATIVE_SAC, commitmentId: id.toString("hex"), expirationLedgerTime: expiresAt.toString(),
    registrationTransactionHash: registrationHash, refundTransactionHash: hash,
    refundTransactionUrl: `https://stellar.expert/explorer/testnet/tx/${hash}`, ledger: confirmed.ledger,
    owner: owner.publicKey(), beneficiary: beneficiary.publicKey(), amountStroops: String(STROOPS_PER_UNIT),
    ownerBeforeRegistrationStroops: ownerBefore, ownerAfterEscrowStroops: ownerEscrowedBalance,
    ownerAfterRefundStroops: await sacBalance(owner.publicKey()), contractBeforeRegistrationStroops: contractBefore,
    contractWhileEscrowedStroops: escrowedBalance, contractAfterRefundStroops: await sacBalance(state.contractId),
    events: decodeEvents(confirmed), localSimulation: false,
  };
  await writeFile(path.join(LOCAL, `refund-${runId}.json`), JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
  return evidence;
}

async function refundKnownExpiredId(hex: string): Promise<Record<string, unknown>> {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("Provide the 64-character commitment ID in hex.");
  const id = Buffer.from(hex, "hex");
  const executor = key("executor");
  const owner = key("safety");
  const ownerBefore = await sacBalance(owner.publicKey());
  const contractBefore = await sacBalance(state.contractId);
  const refundTx = await contractClient.refund({ id }, {
    publicKey: executor.publicKey(), signTransaction: new KeypairSigner(executor, PASSPHRASE),
  });
  const sent = await refundTx.signAndSend();
  const hash = sent.sendTransactionResponse.hash;
  const confirmed = await waitForTransaction(hash);
  const evidence = {
    network: "Stellar Testnet", operation: "refund previously expired commitment", contractId: state.contractId,
    assetContractId: NATIVE_SAC, commitmentId: hex.toLowerCase(), refundTransactionHash: hash,
    refundTransactionUrl: `https://stellar.expert/explorer/testnet/tx/${hash}`, ledger: confirmed.ledger,
    owner: owner.publicKey(), amountReturnedStroops: String(STROOPS_PER_UNIT),
    ownerBeforeRefundStroops: ownerBefore, ownerAfterRefundStroops: await sacBalance(owner.publicKey()),
    contractBeforeRefundStroops: contractBefore, contractAfterRefundStroops: await sacBalance(state.contractId),
    events: decodeEvents(confirmed), localSimulation: false,
  };
  await writeFile(path.join(LOCAL, `refund-recovery-${hex.toLowerCase()}.json`), JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
  return evidence;
}

function digestBytes(value: string): Buffer { return createHash("sha256").update(value).digest(); }

async function executePath(pathIndex: number): Promise<Record<string, unknown>> {
  if (pathIndex !== 0 && pathIndex !== 1) throw new Error("Choose Path A or Path B.");
  const targetUnits = 100n;
  const thresholdUnits = 109n;
  const nonce = state.scenarioCounter++;
  await persistState(); // Burn this proposal ID before any network write to make retries replay-safe.
  const group = digestBytes(`ripple/estuary/${nonce}/group`);
  const beneficiary = key("cooperative");
  const target = [
    { name: "residents" as const, label: "Residents (synthetic)", amount: 60n, role: 0 },
    { name: "makers" as const, label: "Makers (synthetic)", amount: 40n, role: 0 },
  ];
  const additions = pathIndex === 0
    ? [{ name: "direct" as const, label: "Steward (synthetic)", amount: 10n, role: 1 }]
    : [
      { name: "safety" as const, label: "Safety crew (synthetic)", amount: 4n, role: 1 },
      { name: "inspector" as const, label: "Inspector (synthetic)", amount: 5n, role: 1 },
    ];
  const participants = [...target, ...additions];
  const keysBefore: Record<string, string> = {};
  const ids = participants.map((item, index) => digestBytes(`ripple/estuary/${nonce}/commitment/${index}`));
  for (const item of participants) keysBefore[item.label] = await sacBalance(key(item.name).publicKey());
  const beneficiaryBefore = await sacBalance(beneficiary.publicKey());
  const contractBefore = await sacBalance(state.contractId);

  const registrationTransactions: string[] = [];
  for (const [index, item] of participants.entries()) {
    registrationTransactions.push(await registerCommitment({
      id: ids[index], group, owner: key(item.name), beneficiary, amountUnits: item.amount, roles: item.role, thresholdUnits,
    }));
  }
  const preSettlement: Record<string, string> = {};
  for (const item of participants) preSettlement[item.label] = await sacBalance(key(item.name).publicKey());
  preSettlement["Cooperative beneficiary (synthetic)"] = await sacBalance(beneficiary.publicKey());
  preSettlement["Escrow contract"] = await sacBalance(state.contractId);

  const executor = key("executor");
  const settleTx = await contractClient.settle({ ids }, {
    publicKey: executor.publicKey(), signTransaction: new KeypairSigner(executor, PASSPHRASE),
  });
  const settled = await settleTx.signAndSend();
  const hash = settled.sendTransactionResponse.hash;
  const confirmed = await waitForTransaction(hash);
  const postSettlement: Record<string, string> = {};
  for (const item of participants) postSettlement[item.label] = await sacBalance(key(item.name).publicKey());
  postSettlement["Cooperative beneficiary (synthetic)"] = await sacBalance(beneficiary.publicKey());
  postSettlement["Escrow contract"] = await sacBalance(state.contractId);
  const targetReleased = targetUnits * STROOPS_PER_UNIT;
  const extra = additions.reduce((sum, item) => sum + item.amount, 0n);
  const fundedTotal = participants.reduce((sum, item) => sum + item.amount, 0n) * STROOPS_PER_UNIT;
  const evidence = {
    network: "Stellar Testnet",
    scenario: "Estuary Dock (synthetic participants)",
    path: pathIndex === 0 ? "A" : "B",
    nonce,
    contractId: state.contractId,
    assetContractId: NATIVE_SAC,
    registrationTransactionHashes: registrationTransactions,
    settlementTransactionHash: hash,
    settlementTransactionUrl: `https://stellar.expert/explorer/testnet/tx/${hash}`,
    ledger: confirmed.ledger,
    settledStroops: String(fundedTotal),
    targetCommitmentStroops: String(targetReleased),
    addedCommitmentStroops: String(extra * STROOPS_PER_UNIT),
    preRegistrationBalancesStroops: keysBefore,
    preSettlementBalancesStroops: preSettlement,
    postSettlementBalancesStroops: postSettlement,
    contractBalanceBeforeRegistrationStroops: contractBefore,
    beneficiaryBalanceBeforeRegistrationStroops: beneficiaryBefore,
    events: decodeEvents(confirmed),
    localSimulation: false,
  };
  const evidencePath = path.join(LOCAL, `settlement-${nonce}.json`);
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
  return evidence;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(payload));
}

async function readBody(request: IncomingMessage): Promise<any> {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 5_000) throw new Error("Request too large.");
  }
  return body ? JSON.parse(body) : {};
}

async function handleApi(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (!url.pathname.startsWith("/api/")) return false;
  const origin = request.headers.origin;
  const allowedOrigin = `http://127.0.0.1:${PORT}`;
  if (origin && origin !== allowedOrigin) {
    sendJson(response, 403, { error: "Cross-origin requests are not accepted by the local judging service." });
    return true;
  }
  if (url.pathname === "/api/status" && request.method === "GET") {
    sendJson(response, 200, { configured: Boolean(state.contractId), network: "Stellar Testnet", contractId: state.contractId, message: "Connected to Stellar Testnet. Synthetic test identities are held server-side." });
    return true;
  }
  if (url.pathname === "/api/execute" && request.method === "POST") {
    try {
      if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") throw new Error("Use application/json for the local execution request.");
      const body = await readBody(request);
      if (body.scenarioId !== "estuary") throw new Error("Only the Estuary Dock scenario is currently wired to testnet.");
      const evidence = await executePath(Number(body.pathIndex));
      sendJson(response, 200, evidence);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : "Testnet execution failed.", localSimulation: false });
    }
    return true;
  }
  sendJson(response, 404, { error: "Unknown local endpoint." });
  return true;
}

async function serveStatic(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const urlPath = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`).pathname;
  const root = path.join(ROOT, "dist");
  const requested = path.normalize(path.join(root, urlPath === "/" ? "index.html" : decodeURIComponent(urlPath)));
  if (!requested.startsWith(root)) { response.writeHead(400).end(); return; }
  try {
    const content = await readFile(requested);
    const ext = path.extname(requested);
    const type = ext === ".html" ? "text/html; charset=utf-8" : ext === ".js" ? "text/javascript; charset=utf-8" : ext === ".css" ? "text/css; charset=utf-8" : "application/octet-stream";
    response.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff" });
    response.end(content);
  } catch {
    response.writeHead(404).end("Not found");
  }
}

async function serve(): Promise<void> {
  await loadState();
  const app = createServer(async (request, response) => {
    try { if (!(await handleApi(request, response))) await serveStatic(request, response); }
    catch (error) { sendJson(response, 500, { error: error instanceof Error ? error.message : "Internal error." }); }
  });
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`Ripple autonomous judging experience: http://127.0.0.1:${PORT}`);
    console.log(`Stellar Testnet contract: ${state.contractId}`);
    console.log("This local service keeps all synthetic signing keys server-side; the browser receives public evidence only.");
  });
}

const command = process.argv[2];
if (command === "setup") await setup();
else if (command === "serve") await serve();
else if (command === "refund-demo") { await loadState(); console.log(JSON.stringify(await executeRefundDemo(), null, 2)); }
else if (command === "refund-id") { await loadState(); console.log(JSON.stringify(await refundKnownExpiredId(process.argv[3] ?? ""), null, 2)); }
else throw new Error("Run with `npm run testnet:setup`, `npm run judge`, `npm run testnet:refund-demo`, or `npm run testnet:refund-id -- <commitment-id-hex>`.");
