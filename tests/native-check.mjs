// Headless check of the thermometer screens, with a stand-in for the Android bridge.
//   node tests/native-check.mjs http://127.0.0.1:8791/index.html [outDir]
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ = process.argv[2] || "http://127.0.0.1:8791/index.html";
const OUT = process.argv[3];
const PORT = 9336;
const prof = mkdtempSync(join(tmpdir(), "basal-native-"));
const chrome = spawn("chromium", ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 30 && !ws; i++) {
  await sleep(300);
  try {
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    const page = tabs.find((t) => t.type === "page");
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
}
await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === "Log.entryAdded" && d.params.entry.level === "error") errors.push(d.params.entry.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const r = await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (!r.result) { errors.push("cdp: " + JSON.stringify(r.error)); return; }
  if (r.result.exceptionDetails) errors.push("eval: " + r.result.exceptionDetails.exception?.description);
  return r.result.result?.value;
};
const shot = async (name) => {
  if (!OUT) return;
  await sleep(300);
  const r = await cmd("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, "base64"));
};
const logTemp = (v) => ev(`(() => { document.getElementById("takeTempBtn").click(); document.getElementById("tempValue").value = "${v}"; document.getElementById("tempForm").requestSubmit(); })()`);
const lastTemp = () => ev(`JSON.parse(localStorage.getItem("basal-data-v1")).temps.slice(-1)[0].f`);

await cmd("Runtime.enable"); await cmd("Log.enable"); await cmd("Page.enable");
await cmd("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });
await cmd("Page.addScriptToEvaluateOnNewDocument", { source: `
  const Q = "mock-queue";
  if (!localStorage.getItem(Q)) localStorage.setItem(Q, JSON.stringify([
    { id: "t-1", f: 98.34, ts: "2026-12-26T06:30", review: false },
    { id: "t-2", f: 97.98, ts: "2026-12-26T06:31", review: true }]));
  window.mock = { enabled: false, crashOnRemove: false };
  window.BasalNative = {
    queue: () => localStorage.getItem(Q),
    remove: (id) => { if (mock.keep) return false; localStorage.setItem(Q, JSON.stringify(JSON.parse(localStorage.getItem(Q)).filter((q) => q.id !== id))); return true; },
    state: () => JSON.stringify({ enabled: mock.enabled, status: mock.enabled ? "Listening for the thermometer" : "Off", problem: mock.problem || "", battery: false, version: "0.6.0", events: [{ t: Date.now(), m: "Thermometer turned on <b>" }] }),
    listen: (on) => { mock.enabled = on; window.basalNativeChanged(); },
    mirror: (url, d) => { mock.mirrored = { url, d: JSON.parse(d) }; return true; }, enableBluetooth: () => { mock.fixed = true; },
    allowBackground() {}, checkForUpdates() {}, saveFile: (n) => { mock.savedFile = n; },
  };` });
await cmd("Page.navigate", { url: URL_ }); await sleep(1200);
const temps = () => ev(`JSON.parse(localStorage.getItem("basal-data-v1") || '{"temps":[]}').temps`);
const res = {};
let t = await temps();
res.autoSaved = t.length === 1 && t[0].f === 98.34 && t[0].ts === "2026-12-26T06:30";
res.queueDrained = (await ev(`JSON.parse(localStorage.getItem("mock-queue")).map(q => q.id).join()`)) === "t-2";
res.reviewShown = await ev(`document.querySelectorAll("#thermoReview .review").length === 1`);
await shot("n1-review");
await ev(`document.querySelector("#thermoReview .primary").click()`);
t = await temps(); res.reviewSaved = t.length === 2 && t[1].f === 97.98;
res.mirrorsLog = await ev(`mock.mirrored.d.temps.length === 2 && mock.mirrored.url === ""`);
res.reviewGone = await ev(`document.getElementById("thermoReview").hidden`);
// a reading that could not be dropped from the queue must not be logged twice
await ev(`mock.keep = true; localStorage.setItem("mock-queue", JSON.stringify([{ id: "t-3", f: 97.5, ts: "2026-12-25T06:30", review: false }])); basalNativeChanged(); basalNativeChanged()`);
res.noDuplicates = (await temps()).length === 3;
await ev(`document.getElementById("thermoHome").click()`);
res.listening = (await ev(`document.getElementById("thermoHome").textContent`)).includes("Listening");
await shot("n2-listening");
await ev(`mock.problem = "Bluetooth is off, so readings won’t be saved automatically."; basalNativeChanged()`);
res.warns = await ev(`!document.getElementById("thermoProblem").hidden && (document.getElementById("thermoFix").click(), mock.fixed === true)`);
await shot("n4-problem");
await ev(`mock.problem = ""; basalNativeChanged()`); res.warningClears = await ev(`document.getElementById("thermoProblem").hidden`);
await ev(`document.getElementById("settingsBtn").click()`); await ev(`document.querySelector("#thermoSettings details").open = true`);
res.logEscaped = await ev(`document.querySelector("#thermoLog li").textContent.includes("<b>")`);
await shot("n3-settings");
await ev(`document.getElementById("exportBtn").click()`); res.exportsNatively = await ev(`!!mock.savedFile`);
res.backClosesDialog = await ev(`basalBack() && !document.querySelector("dialog[open]")`);
res.backLeavesHome = await ev(`basalBack() === false`);
res.noServiceWorker = await ev(`navigator.serviceWorker.getRegistration().then(r => !r)`);
const ok = Object.values(res).every((v) => v === true) && !errors.length;
console.log(JSON.stringify({ ...res, errors }, null, 1)); console.log(ok ? "PASS" : "FAIL");
ws.close(); chrome.kill(); await sleep(300); rmSync(prof, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
