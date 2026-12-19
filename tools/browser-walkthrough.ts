// Headless Chrome walkthrough of the judging experience via the DevTools protocol.
//   node --import tsx tools/browser-walkthrough.ts [url] [--execute]
// Requires Google Chrome/Chromium on PATH (CHROME env overrides). Writes screenshots and a
// JSON report to evidence/$RIPPLE_PHASE/walkthrough/ (default phase4d). With --execute, it also prepares and executes
// the selected path against the connected testnet service.

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "evidence", process.env.RIPPLE_PHASE ?? "phase4d", "walkthrough");
const url = process.argv.find((a) => a.startsWith("http")) ?? "http://127.0.0.1:4173/";
const doExecute = process.argv.includes("--execute");
const port = 9333;

const chrome = spawn(process.env.CHROME ?? "google-chrome", [
  "--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, "--window-size=1440,1000", "about:blank",
], { stdio: "ignore" });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ws: WebSocket;
let nextId = 1;
const pending = new Map<number, (v: any) => void>();

async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
      const page = list.find((t) => t.type === "page");
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); break; }
    } catch { /* not ready */ }
    await sleep(250);
  }
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  });
}

function cdp(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
}

async function evaluate<T = unknown>(expr: string): Promise<T> {
  const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value as T;
}

async function shot(name: string) {
  const r = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: true });
  await writeFile(path.join(OUT, `${name}.jpg`), Buffer.from(r.result.data, "base64"));
}

const snapshot = () => evaluate<{ badge: string; blocked: string; paths: string[]; selected: string | null; prepareDisabled: boolean; executeDisabled: boolean; status: string }>(`(() => ({
  badge: document.querySelector('.mode-badge')?.textContent?.trim() ?? '',
  blocked: document.querySelector('.why-blocked ul')?.textContent?.trim().replace(/\\s+/g, ' ') ?? '',
  paths: [...document.querySelectorAll('.path-card .path-kicker')].map((e) => e.textContent.trim()),
  selected: document.querySelector('.path-card.selected .path-kicker')?.textContent?.trim() ?? null,
  prepareDisabled: document.querySelector('#prepare')?.disabled ?? true,
  executeDisabled: document.querySelector('#execute')?.disabled ?? true,
  status: document.querySelector('.execution-state strong')?.textContent?.trim() ?? '',
}))()`);

const click = (sel: string) => evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);

async function main() {
  await mkdir(OUT, { recursive: true });
  await connect();
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Page.navigate", { url });
  await sleep(2_500);
  const report: Record<string, unknown> = { url, at: new Date().toISOString() };
  report["1_initial"] = await snapshot();
  await shot("1-initial");

  await click('[data-toggle="D"]'); await sleep(300);
  report["2_remove_D"] = await snapshot();
  await shot("2-remove-D");
  await click('[data-toggle="D"]'); await sleep(300);

  await evaluate(`(() => { const s = document.querySelector('[data-cvariant]'); s.value = 'all_three'; s.dispatchEvent(new Event('change')); })()`); await sleep(300);
  report["3_condition_D_AND_E_AND_F"] = await snapshot();
  await evaluate(`(() => { const s = document.querySelector('[data-cvariant]'); s.value = 'original'; s.dispatchEvent(new Event('change')); })()`); await sleep(300);

  await evaluate(`(() => { const i = document.querySelector('[data-amend="D"]'); i.value = '11'; i.dispatchEvent(new Event('change')); })()`); await sleep(300);
  report["4_amend_D_to_11"] = await snapshot();
  await shot("4-amend-D");
  await click("#reset"); await sleep(300);

  await click('[data-path="EF"]'); await sleep(300);
  report["5_select_EF"] = await snapshot();
  await shot("5-select-EF");

  if (doExecute) {
    await click("#prepare");
    for (let i = 0; i < 60 && (await snapshot()).executeDisabled; i++) await sleep(1_000);
    report["6_prepared"] = await snapshot();
    await shot("6-prepared");
    await click("#execute");
    for (let i = 0; i < 240 && !(await evaluate<boolean>("!!document.querySelector('.evidence')")); i++) await sleep(1_000);
    report["7_executed"] = { ...(await snapshot()), evidence: await evaluate<string>("document.querySelector('.evidence')?.innerText ?? ''") };
    await shot("7-executed");
  }

  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(500);
  report.mobileOverflow = await evaluate<boolean>("document.documentElement.scrollWidth > window.innerWidth");
  await shot("8-mobile-390");
  await writeFile(path.join(OUT, `report${doExecute ? "-testnet" : "-simulation"}.json`), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { ws?.close(); chrome.kill(); });
