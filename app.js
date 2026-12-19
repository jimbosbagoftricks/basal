import { analyze, today, ymd, addDays, diffDays, inPeriod, sortedPeriods, DEFAULT_LUTEAL } from "./cycle.js";

const VERSION = "0.2.0";
const KEY = "basal-data-v1";
const $ = (id) => document.getElementById(id);

// ---------- storage ----------
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.temps) && Array.isArray(d.periods)) return d;
  } catch {}
  return { temps: [], periods: [] };
}
let data = load();
function save() {
  localStorage.setItem(KEY, JSON.stringify(data));
  render();
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- formatting ----------
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function fmtDay(s, opts = { weekday: "short", month: "short", day: "numeric" }) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
}
const short = (s) => fmtDay(s, { month: "short", day: "numeric" });
function fmtTime(ts) {
  const [h, m] = ts.slice(11, 16).split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
const f1 = (x) => Number(x).toFixed(1);
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- view state ----------
let view = "home";
let monthCursor = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; })();
let graphCycleIdx = null; // index into analysis.cycles; null = latest
let A = analyze(data);

function show(v) {
  view = v;
  for (const id of ["home", "graph", "insights"]) $("view-" + id).hidden = id !== v;
  $("backBtn").hidden = v === "home";
  $("viewTitle").textContent = { home: "Basal", graph: "Temperature graph", insights: "Ovulation insights" }[v];
  if (v !== "home") history.pushState({ v }, "");
  render();
  window.scrollTo(0, 0);
}
window.addEventListener("popstate", () => { if (view !== "home") { view = "home"; show("home"); } });
$("backBtn").onclick = () => history.back();

// ---------- projections for the calendar ----------
// Map of day -> {predicted, fertile, ovul, ovulConfirmed}
function projection() {
  const marks = new Map();
  const mark = (d, k) => { const m = marks.get(d) || {}; m[k] = true; marks.set(d, m); };
  for (const c of A.cycles) if (c.shift) mark(c.shift.ovulationDay, "ovulConfirmed");
  const p = A.prediction;
  if (!p) return marks;
  const now = today();
  const best = p.personal || p.standard;
  const ovOffset = diffDays(p.cycleStart, best.ovulation);
  const periodLens = sortedPeriods(data.periods).filter((x) => x.end).map((x) => diffDays(x.start, x.end) + 1);
  const pLen = periodLens.length ? Math.round(periodLens.slice(-6).reduce((a, b) => a + b, 0) / Math.min(6, periodLens.length)) : 5;

  // current cycle fertile window (unless already confirmed by temps)
  if (!p.confirmed) {
    for (let d = best.fertileStart; d <= best.fertileEnd; d = addDays(d, 1)) mark(d, "fertile");
    mark(best.ovulation, "ovul");
  }
  // next period + two more projected cycles
  let start = p.nextPeriod;
  const len = Math.round(A.avgCycle);
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < pLen; i++) { const d = addDays(start, i); if (d >= now || k === 0) mark(d, "predicted"); }
    if (k < 2) {
      const ov = addDays(start, ovOffset);
      for (let i = -5; i <= 1; i++) mark(addDays(ov, i), "fertile");
      mark(ov, "ovul");
    }
    start = addDays(start, len);
  }
  return marks;
}

// ---------- render: home ----------
function renderHeaderLine() {
  const p = A.prediction;
  const el = $("cycleLine");
  if (!p) { el.textContent = data.periods.length ? "" : "Log a period start to begin predictions"; return; }
  const left = diffDays(today(), p.nextPeriod);
  const when = left > 1 ? `in ${left} days` : left === 1 ? "tomorrow" : left === 0 ? "today" : `${-left} days late`;
  el.textContent = `Cycle day ${p.cycleDay} · period expected ${when}`;
}

function renderCalendar() {
  const { y, m } = monthCursor;
  $("monthLabel").textContent = `${MONTHS[m]} ${y}`;
  const first = new Date(y, m, 1);
  const startDay = addDays(ymd(first), -first.getDay());
  const marks = projection();
  const byDay = new Map(A.bbt.map((b) => [b.day, b.f]));
  const now = today();
  const grid = $("calGrid");
  grid.innerHTML = "";
  for (let i = 0; i < 42; i++) {
    const d = addDays(startDay, i);
    const [, dm, dd] = d.split("-").map(Number);
    if (i >= 35 && dm - 1 !== m) break;
    const b = document.createElement("button");
    b.className = "day";
    const mk = marks.get(d) || {};
    const isPeriod = inPeriod(data.periods, d, now);
    if (dm - 1 !== m) b.classList.add("out");
    if (isPeriod) b.classList.add("period");
    else if (mk.predicted) b.classList.add("predicted");
    else if (mk.fertile) b.classList.add("fertile");
    if (mk.ovulConfirmed) b.classList.add("ovul-confirmed");
    else if (mk.ovul) b.classList.add("ovul");
    if (d === now) b.classList.add("today");
    const t = byDay.get(d);
    b.innerHTML = `<span class="n">${dd}</span><span class="t">${t ? f1(t) : ""}</span>`;
    b.setAttribute("aria-label", fmtDay(d) + (t ? `, ${f1(t)} degrees` : "") + (isPeriod ? ", period" : ""));
    b.onclick = () => openDay(d);
    grid.appendChild(b);
  }
  const open = openPeriod();
  $("periodBtn").textContent = open ? "Period ended" : "Period started";
}

const openPeriod = () => data.periods.find((p) => !p.end);
$("prevMonth").onclick = () => { monthCursor.m--; if (monthCursor.m < 0) { monthCursor.m = 11; monthCursor.y--; } renderCalendar(); };
$("nextMonth").onclick = () => { monthCursor.m++; if (monthCursor.m > 11) { monthCursor.m = 0; monthCursor.y++; } renderCalendar(); };

// ---------- periods ----------
function startPeriod(day) {
  if (data.periods.some((p) => p.start === day)) return toast("Already marked");
  const covering = data.periods.find((p) => p.end && day > p.start && day <= p.end);
  if (covering) return toast("That day is already inside a period");
  // close any open period before this one
  // an earlier period left open (end never tapped): assume 5 days, never past the day before this one
  for (const p of data.periods) if (!p.end && p.start < day) {
    const guess = addDays(p.start, 4), dayBefore = addDays(day, -1);
    p.end = guess < dayBefore ? guess : dayBefore;
  }
  data.periods.push({ start: day, end: null });
  save(); toast(`Period start · ${short(day)}`);
}
function endPeriod(day) {
  const cands = sortedPeriods(data.periods).filter((p) => p.start <= day);
  const p = cands[cands.length - 1];
  if (!p) return toast("No period start before that day");
  if (diffDays(p.start, day) > 14) return toast("That's more than 2 weeks after the start");
  const real = data.periods.find((x) => x.start === p.start);
  real.end = day;
  save(); toast(`Period end · ${short(day)}`);
}
function removePeriod(start) {
  if (!confirm(`Remove the period starting ${short(start)}?`)) return;
  data.periods = data.periods.filter((p) => p.start !== start);
  save();
}
$("periodBtn").onclick = () => (openPeriod() ? endPeriod(today()) : startPeriod(today()));

// ---------- temperature dialog ----------
let editing = null;
function openTemp(entry = null, day = null) {
  editing = entry;
  const now = new Date();
  const ts = entry ? entry.ts : `${day || ymd(now)}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  $("tempTitle").textContent = entry ? "Edit temperature" : "Log temperature";
  $("tempValue").value = entry ? f1(entry.f) : "";
  $("tempDate").value = ts.slice(0, 10);
  $("tempTime").value = ts.slice(11, 16);
  $("tempDate").max = today();
  $("tempError").textContent = "";
  $("tempDelete").hidden = !entry;
  $("tempDialog").showModal();
  setTimeout(() => $("tempValue").focus(), 50);
}
$("takeTempBtn").onclick = () => openTemp();
$("tempCancel").onclick = () => $("tempDialog").close();
$("tempForm").onsubmit = (e) => {
  e.preventDefault();
  const raw = $("tempValue").value.replace(",", ".");
  const f = Math.round(parseFloat(raw) * 10) / 10;
  if (!isFinite(f) || f < 93 || f > 106) { $("tempError").textContent = "Enter a temperature between 93.0 and 106.0 °F"; return; }
  const ts = `${$("tempDate").value}T${$("tempTime").value}`;
  if (editing) Object.assign(data.temps.find((t) => t.id === editing.id), { f, ts });
  else data.temps.push({ id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), ts, f });
  $("tempDialog").close();
  save();
  toast(`${f1(f)} °F logged · ${short(ts.slice(0, 10))} ${fmtTime(ts)}`);
  if ($("dayDialog").open) openDay(ts.slice(0, 10));
};
$("tempDelete").onclick = () => {
  if (!editing || !confirm("Delete this reading?")) return;
  data.temps = data.temps.filter((t) => t.id !== editing.id);
  const day = editing.ts.slice(0, 10);
  $("tempDialog").close(); save();
  if ($("dayDialog").open) openDay(day);
};

// ---------- day dialog ----------
function readingItem(t) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.innerHTML = `<span><span class="f">${f1(t.f)} °F</span></span><span class="meta">${short(t.ts.slice(0, 10))} · ${fmtTime(t.ts)}</span>`;
  b.onclick = () => openTemp(t);
  li.appendChild(b);
  return li;
}
function openDay(day) {
  const now = today();
  $("dayTitle").textContent = fmtDay(day, { weekday: "long", month: "long", day: "numeric" });
  const p = A.prediction;
  const cyc = [...A.cycles].reverse().find((c) => c.start <= day);
  $("daySub").textContent = cyc ? `Cycle day ${diffDays(cyc.start, day) + 1}` : "";
  const list = $("dayReadings"); list.innerHTML = "";
  const temps = data.temps.filter((t) => t.ts.startsWith(day)).sort((a, b) => a.ts.localeCompare(b.ts));
  if (!temps.length) list.innerHTML = `<li class="empty">No temperature logged</li>`;
  temps.forEach((t) => list.appendChild(readingItem(t)));

  const acts = $("dayActions"); acts.innerHTML = "";
  const btn = (label, fn, cls = "secondary") => { const b = document.createElement("button"); b.className = cls; b.textContent = label; b.onclick = fn; acts.appendChild(b); };
  if (day <= now) btn("+ Add temperature for this day", () => openTemp(null, day), "primary");
  const startHere = data.periods.find((x) => x.start === day);
  if (startHere) btn("Remove this period", () => { removePeriod(day); openDay(day); }, "danger");
  else if (day <= now) btn("Period started this day", () => { startPeriod(day); openDay(day); });
  if (day <= now && data.periods.some((x) => x.start < day)) btn("Period ended this day", () => { endPeriod(day); openDay(day); });
  if (!$("dayDialog").open) $("dayDialog").showModal();
}
$("dayClose").onclick = () => $("dayDialog").close();

// ---------- graph ----------
$("graphBtn").onclick = () => { graphCycleIdx = null; show("graph"); };
$("prevCycle").onclick = () => { graphCycleIdx = Math.max(0, curGraphIdx() - 1); renderGraph(); };
$("nextCycle").onclick = () => { graphCycleIdx = Math.min(A.cycles.length - 1, curGraphIdx() + 1); renderGraph(); };
const curGraphIdx = () => (graphCycleIdx == null ? A.cycles.length - 1 : graphCycleIdx);

function renderGraph() {
  let start, end, cyc = null;
  if (A.cycles.length) {
    cyc = A.cycles[curGraphIdx()];
    start = cyc.start; end = cyc.end;
    const n = A.cycles.length;
    $("graphLabel").textContent = curGraphIdx() === n - 1 ? `This cycle · from ${short(start)}` : `${short(start)} – ${short(end)}`;
    $("prevCycle").disabled = curGraphIdx() === 0;
    $("nextCycle").disabled = curGraphIdx() === n - 1;
  } else {
    end = today(); start = addDays(end, -34);
    $("graphLabel").textContent = "Last 35 days";
    $("prevCycle").disabled = $("nextCycle").disabled = true;
  }
  const pts = A.bbt.filter((b) => b.day >= start && b.day <= end);
  const days = Math.max(28, diffDays(start, end) + 1, cyc && cyc === A.cycles[A.cycles.length - 1] ? Math.round(A.avgCycle) : 0);

  const W = 360, H = 230, L = 34, R = 8, T = 10, B = 26;
  const fs = pts.map((p) => p.f);
  let lo = Math.min(96.8, ...fs) - 0.1, hi = Math.max(98.4, ...fs) + 0.1;
  lo = Math.floor(lo * 5) / 5; hi = Math.ceil(hi * 5) / 5;
  const x = (day) => L + (diffDays(start, day) + 0.5) * ((W - L - R) / days);
  const y = (f) => T + (hi - f) * ((H - T - B) / (hi - lo));
  const colW = (W - L - R) / days;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Basal temperature chart">`;
  // period shading
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i);
    if (inPeriod(data.periods, d)) s += `<rect x="${L + i * colW}" y="${T}" width="${colW}" height="${H - T - B}" class="c-period"/>`;
  }
  // grid
  const step = hi - lo > 2.4 ? 0.5 : 0.2;
  for (let g = Math.ceil(lo / step) * step; g <= hi + 1e-9; g += step) {
    s += `<line x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}" class="c-grid"/>`;
    s += `<text x="${L - 4}" y="${y(g) + 3}" text-anchor="end" class="c-axis">${g.toFixed(1)}</text>`;
  }
  for (let i = 0; i < days; i += 7) s += `<text x="${L + (i + 0.5) * colW}" y="${H - 8}" text-anchor="middle" class="c-axis">${A.cycles.length ? "CD" + (i + 1) : short(addDays(start, i))}</text>`;
  // coverline + ovulation
  if (cyc && cyc.shift) {
    const sh = cyc.shift;
    s += `<line x1="${L}" x2="${W - R}" y1="${y(sh.coverline)}" y2="${y(sh.coverline)}" class="c-cover"/>`;
    const ox = x(sh.ovulationDay) + colW / 2;
    s += `<line x1="${ox}" x2="${ox}" y1="${T}" y2="${H - B}" class="c-ov"/>`;
    s += `<text x="${ox + 3}" y="${T + 9}" class="c-ov-label">ovulation</text>`;
  }
  // line + points
  if (pts.length) {
    s += `<polyline class="c-line" points="${pts.map((p) => `${x(p.day)},${y(p.f)}`).join(" ")}"/>`;
    for (const p of pts) s += `<circle cx="${x(p.day)}" cy="${y(p.f)}" r="3.2" class="c-pt"/>`;
  }
  s += `</svg>`;
  $("chart").innerHTML = s;

  let note;
  if (!pts.length) note = "No readings in this range yet. Take your temperature right after waking, before getting up.";
  else if (cyc && cyc.shift) note = `Temperature rise confirmed ${short(cyc.shift.confirmedDay)}. Estimated ovulation ${short(cyc.shift.ovulationDay)} (cycle day ${cyc.ovulationCycleDay}). Dashed line: coverline ${f1(cyc.shift.coverline)} °F.`;
  else note = "No sustained temperature rise detected yet. Chart uses the first reading of each day.";
  $("graphNote").textContent = note;

  const list = $("readingList"); list.innerHTML = "";
  const rs = data.temps.filter((t) => t.ts.slice(0, 10) >= start && t.ts.slice(0, 10) <= end).sort((a, b) => b.ts.localeCompare(a.ts));
  if (!rs.length) list.innerHTML = `<li class="empty">No readings</li>`;
  rs.forEach((t) => list.appendChild(readingItem(t)));
}

// ---------- insights ----------
$("insightsBtn").onclick = () => show("insights");
function renderInsights() {
  const p = A.prediction;
  const el = $("insights");
  if (!p) {
    el.innerHTML = `<div class="card ins"><h3>Getting started</h3><p class="sub">Tap a day on the calendar (or “Period started”) to log the first day of a period. Predictions start right away using a standard 28-day model and learn from her own data as cycles and temperatures accumulate.</p></div>`;
    return;
  }
  const cmp = (lbl, o, cls = "") => o
    ? `<div class="${cls}"><div class="lbl">${lbl}</div><div class="big">${short(o.ovulation)}</div><div class="sub">Fertile ${short(o.fertileStart)}–${short(o.fertileEnd)}</div></div>`
    : `<div class="${cls}"><div class="lbl">${lbl}</div><div class="big">—</div><div class="sub">Needs at least one full cycle with a detected temperature rise</div></div>`;
  let html = `<div class="card ins"><h3>This cycle</h3><div class="kv">
    <span>Started</span><b>${short(p.cycleStart)}</b>
    <span>Cycle day</span><b>${p.cycleDay}</b>
    <span>Next period expected</span><b>${short(p.nextPeriod)}</b>
    ${p.confirmed ? `<span>Ovulation (by temperature)</span><b>${short(p.confirmed.ovulationDay)} ✓</b>` : ""}
  </div>${p.confirmed && p.nextPeriod !== p.nextPeriodByCalendar ? `<p class="note">Period date adjusted from the confirmed ovulation (calendar alone says ${short(p.nextPeriodByCalendar)}).</p>` : ""}</div>`;

  html += `<div class="card ins"><h3>Ovulation prediction</h3><div class="compare">
    ${cmp("Standard model", p.standard)}
    ${cmp("Her pattern", p.personal, "mine")}
  </div><p class="note">Standard: ovulation 14 days before the expected period. Her pattern: learned from ${p.personal ? p.personal.basedOn + " past cycle" + (p.personal.basedOn > 1 ? "s" : "") : "past cycles"} where her temperature showed when ovulation actually happened.${p.confirmed ? " This cycle is already confirmed by temperature." : ""}</p></div>`;

  const stats = [
    ["Average cycle", A.cyclesUsed ? `${A.avgCycle} days` : `28 days (default)`],
    ["Cycle range", A.cycleRange ? `${A.cycleRange[0]}–${A.cycleRange[1]} days` : "—"],
    ["Typical ovulation", A.avgOvDay != null ? `cycle day ${A.avgOvDay}` : "—"],
    ["Ovulation range", A.ovDaySamples.length ? `CD ${Math.min(...A.ovDaySamples)}–${Math.max(...A.ovDaySamples)}` : "—"],
    ["Luteal phase", A.avgLuteal != null ? `${A.avgLuteal} days` : `${DEFAULT_LUTEAL} (assumed)`],
  ];
  html += `<div class="card ins"><h3>Her history</h3><div class="kv">${stats.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join("")}</div>`;
  if (A.avgLuteal != null && (A.avgLuteal < 10 || A.avgLuteal > 16)) html += `<p class="note">Her luteal phase averages ${A.avgLuteal} days, outside the typical 10–16. Worth mentioning to a clinician if trying to conceive.</p>`;
  const rows = [...A.cycles].reverse().map((c) => `<tr><td>${short(c.start)}</td><td>${c.length ?? "now"}</td><td>${c.ovulationCycleDay ?? "—"}</td><td>${c.luteal ?? "—"}</td><td>${c.readings}</td></tr>`).join("");
  html += `<table class="hist"><thead><tr><th>Cycle start</th><th>Days</th><th>Ov. CD</th><th>Luteal</th><th>Temps</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">Ovulation is detected when 3 waking temps in a row rise above the highest of the 6 before (the coverline), the third by at least 0.2 °F. Missed mornings, illness, alcohol, poor sleep or a different wake time can hide or fake a rise.</p></div>`;
  el.innerHTML = html;
}

// ---------- theme ----------
const THEME_KEY = "basal-theme";
function applyTheme(t) {
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  for (const b of document.querySelectorAll("#themeSeg button")) b.setAttribute("aria-pressed", String(b.dataset.theme === (t || "system")));
  // status bar color follows the actual background
  requestAnimationFrame(() => document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
}
for (const b of document.querySelectorAll("#themeSeg button")) b.onclick = () => {
  const t = b.dataset.theme;
  if (t === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, t);
  applyTheme(t);
};
applyTheme(localStorage.getItem(THEME_KEY) || "system");
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(localStorage.getItem(THEME_KEY) || "system"));

// ---------- settings / data ----------
$("settingsBtn").onclick = () => { $("versionLine").textContent = `Version ${VERSION} · ${data.temps.length} readings · ${data.periods.length} periods`; $("settingsDialog").showModal(); };
$("settingsClose").onclick = () => $("settingsDialog").close();
async function download(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("exportBtn").onclick = () => download(`basal-backup-${today()}.json`, JSON.stringify({ app: "basal", version: VERSION, exported: new Date().toISOString(), ...data }, null, 2), "application/json");
$("csvBtn").onclick = () => download(`basal-temps-${today()}.csv`, "date,time,temp_f\n" + [...data.temps].sort((a, b) => a.ts.localeCompare(b.ts)).map((t) => `${t.ts.slice(0, 10)},${t.ts.slice(11, 16)},${f1(t.f)}`).join("\n"), "text/csv");
$("importFile").onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = "";
  if (!file) return;
  try {
    const d = JSON.parse(await file.text());
    if (!Array.isArray(d.temps) || !Array.isArray(d.periods)) throw new Error("bad file");
    const temps = d.temps.filter((t) => typeof t.ts === "string" && typeof t.f === "number").map((t) => ({ id: String(t.id || crypto.randomUUID()), ts: t.ts.slice(0, 16), f: t.f }));
    const periods = d.periods.filter((p) => typeof p.start === "string").map((p) => ({ start: p.start.slice(0, 10), end: p.end ? String(p.end).slice(0, 10) : null }));
    if (!confirm(`Replace current data with ${temps.length} readings and ${periods.length} periods from the backup?`)) return;
    data = { temps, periods }; save(); $("settingsDialog").close(); toast("Backup restored");
  } catch { alert("That file isn't a Basal backup."); }
};
$("wipeBtn").onclick = () => {
  if (!confirm("Delete ALL temperatures and periods on this phone? Export a backup first if unsure.")) return;
  data = { temps: [], periods: [] }; save(); $("settingsDialog").close();
};
// light-dismiss dialogs by tapping the backdrop
for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => { if (e.target === d) d.close(); });

// ---------- render ----------
function render() {
  A = analyze(data);
  renderHeaderLine();
  if (view === "home") renderCalendar();
  if (view === "graph") renderGraph();
  if (view === "insights") renderInsights();
}
render();
// roll over at midnight / when reopened
document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });

// ---------- service worker + update prompt ----------
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("./service-worker.js").then((reg) => {
    const prompt = (w) => {
      $("updateBar").hidden = false;
      $("updateNow").onclick = () => w.postMessage({ type: "SKIP_WAITING" });
      $("updateLater").onclick = () => ($("updateBar").hidden = true);
    };
    if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) prompt(w); });
    });
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
