// Headless smoke test of the real app in Chromium (no dependencies).
//   python3 -m http.server 8791 --bind 127.0.0.1 &   (from the repo root)
//   node tests/browser-check.mjs http://127.0.0.1:8791/index.html [outDir]
// Seeds three past cycles + the current one, logs readings, visits every view,
// and fails on any page error. Screenshots go to outDir when given.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_ = process.argv[2] || "http://127.0.0.1:8791/index.html";
const OUT = process.argv[3];
const PORT = 9335;
const prof = mkdtempSync(join(tmpdir(), "basal-chk-"));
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
await cmd("Page.navigate", { url: URL_ }); await sleep(1200);
await ev(`(async () => {
  const { addDays, today } = await import("./cycle.js");
  const now = today(), cur = addDays(now, -10), lens = [29, 31, 30], ovs = [17, 18, 17];
  let s = addDays(cur, -90); const starts = [];
  for (const L of lens) { starts.push(s); s = addDays(s, L); }
  starts.push(cur);
  const temps = []; let k = 0;
  starts.forEach((st, ci) => {
    const len = ci < 3 ? lens[ci] : 10;
    for (let d = 0; d < len; d++) {
      const day = addDays(st, d); if (day >= now) break;
      if (d % 9 === 4) continue;
      const high = ci < 3 && d + 1 > ovs[ci];
      const f = (high ? 97.8 : 97.2) + ((d * 7) % 5 - 2) * 0.05;
      temps.push({ id: "s" + k++, ts: day + "T06:" + String(10 + (d % 40)).padStart(2, "0"), f: Math.round(f * 10) / 10 });
    }
  });
  const periods = starts.map((st, i) => ({ start: st, end: addDays(st, 4) }));
  localStorage.setItem("basal-data-v1", JSON.stringify({ temps, periods }));
})()`);
await cmd("Page.reload"); await sleep(1200);

const res = {};
await logTemp("97.45"); await sleep(300);
res.saved = await lastTemp();
res.todayCell = await ev(`document.querySelector(".day.today .t").textContent`);
res.olderCell = await ev(`[...document.querySelectorAll(".day:not(.out) .t")].map(e => e.textContent).find(Boolean)`);
await shot("1-home");
await logTemp("97.456"); await sleep(200);
res.rejects3dp = (await ev(`document.getElementById("tempDialog").open`)) && (await lastTemp()) === 97.45;
await shot("2-temp-rejected");
await ev(`document.getElementById("tempDialog").close()`);
await ev(`document.getElementById("graphBtn").click()`); await sleep(200);
res.listShows = await ev(`document.querySelector("#readingList .f").textContent`);
await shot("3-graph");
await ev(`document.getElementById("prevCycle").click()`); await shot("4-graph-prev");
await ev(`history.back()`); await sleep(200);
await ev(`document.getElementById("insightsBtn").click()`); await shot("5-insights");
await ev(`history.back()`); await sleep(200);
await ev(`document.getElementById("settingsBtn").click()`); await shot("6-settings");
res.serviceWorker = await ev(`navigator.serviceWorker.getRegistration().then(r => !!r)`);
res.errors = errors;

const ok = res.saved === 97.45 && res.todayCell === "97.45" && res.rejects3dp && res.listShows === "97.45 °F" && res.serviceWorker && !errors.length;
console.log(JSON.stringify(res, null, 1));
console.log(ok ? "PASS" : "FAIL");
ws.close(); chrome.kill(); await sleep(300); rmSync(prof, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
