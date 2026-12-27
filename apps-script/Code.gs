/**
 * Basal cloud backup — Google Apps Script bound to a Google Sheet.
 *
 * The Basal app POSTs its full data here after every change. This script:
 *   - keeps the latest full backup (raw JSON, in the hidden "_raw" sheet) for one-tap restore,
 *   - rewrites readable "Temperatures" and "Periods" tabs,
 *   - refuses a backup that would wipe or sharply shrink existing data (e.g. a reset phone),
 *     unless the app explicitly forces it.
 *
 * No secret lives in this file: setup() generates a random key and keeps it in this
 * script's properties. Sheet version history (File → Version history) is a second safety net.
 *
 * Setup: see README → "Cloud backup".
 *
 * @OnlyCurrentDoc  (asks Google for access to this one spreadsheet, not all of them)
 */

// Paste the Web app URL here after deploying (Deploy → Manage deployments). It is not secret; the key is.
// ScriptApp.getService().getUrl() is not used because, from a menu, it returns an address the phone cannot open.
const WEB_APP_URL = "";
const RAW_SHEET = "_raw";
const CHUNK = 40000; // stay under the 50,000-character cell limit

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Basal")
    .addItem("Show backup link", "showBackupLink")
    .addItem("Generate a new key (disconnects the phone)", "resetKey")
    .addToUi();
}

/** Run once from the editor: creates the key and the tabs. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty("BASAL_KEY")) props.setProperty("BASAL_KEY", newKey_());
  ensureSheets_();
  Logger.log("Setup done. Deploy as a web app, then use the Basal menu → Show backup link.");
}

function resetKey() {
  const ui = SpreadsheetApp.getUi();
  if (ui.alert("Generate a new key?", "The phone will stop backing up until it gets the new link.", ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty("BASAL_KEY", newKey_());
  showBackupLink();
}

function showBackupLink() {
  const key = PropertiesService.getScriptProperties().getProperty("BASAL_KEY");
  const url = WEB_APP_URL;
  const ui = SpreadsheetApp.getUi();
  if (!key) return ui.alert("Run setup() from Extensions → Apps Script first.");
  if (!url) return ui.alert("Deploy first: Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone), then paste its URL into WEB_APP_URL in the script.");
  const link = url + "?key=" + key;
  const setupLink = "https://jimbosbagoftricks.github.io/basal/#backup=" + encodeURIComponent(link);
  const html = HtmlService.createHtmlOutput(
    '<div style="font:14px sans-serif">' +
    "<p><b>Easiest:</b> open this link on her phone in Chrome (it connects the app automatically):</p>" +
    '<textarea style="width:100%;height:90px" onclick="this.select()">' + setupLink + "</textarea>" +
    "<p>Or paste this backup link into Basal → ⚙ → Cloud backup:</p>" +
    '<textarea style="width:100%;height:70px" onclick="this.select()">' + link + "</textarea>" +
    "<p style=\"color:#a00\">Anyone with this link can read and overwrite the backup. Don't post it anywhere public.</p></div>"
  ).setWidth(520).setHeight(380);
  ui.showModalDialog(html, "Basal backup link");
}

// ---------- web app ----------

function doGet(e) {
  return handle_(e, function () {
    const action = e.parameter.action || "status";
    if (action === "restore") {
      const raw = readRaw_();
      if (!raw) return { ok: false, reason: "empty", message: "No backup stored yet." };
      return { ok: true, data: JSON.parse(raw), meta: meta_() };
    }
    return { ok: true, meta: meta_() };
  });
}

function doPost(e) {
  return handle_(e, function () {
    const body = JSON.parse(e.postData.contents);
    if (body.action !== "backup") return { ok: false, reason: "bad_action" };
    const data = clean_(body.data);
    const incoming = data.temps.length + data.periods.length;
    const m = meta_();
    const stored = m.temps + m.periods;
    // Guard against a wiped or replaced phone overwriting the real history.
    if (!body.force && stored >= 5 && (incoming === 0 || incoming < stored * 0.8)) {
      return { ok: false, reason: "shrink", meta: m,
        message: "Backup has " + stored + " records but the phone has " + incoming + "." };
    }
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      writeRaw_(JSON.stringify(data));
      writeTables_(data);
      const props = PropertiesService.getScriptProperties();
      props.setProperties({
        LAST_BACKUP: new Date().toISOString(),
        COUNT_TEMPS: String(data.temps.length),
        COUNT_PERIODS: String(data.periods.length),
      });
    } finally {
      lock.releaseLock();
    }
    return { ok: true, meta: meta_() };
  });
}

function handle_(e, fn) {
  let out;
  try {
    const key = PropertiesService.getScriptProperties().getProperty("BASAL_KEY");
    if (!key || !e || !e.parameter || e.parameter.key !== key) out = { ok: false, reason: "auth", message: "Backup link is not valid." };
    else out = fn();
  } catch (err) {
    out = { ok: false, reason: "error", message: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- storage ----------

function clean_(d) {
  if (!d || !Array.isArray(d.temps) || !Array.isArray(d.periods)) throw new Error("Malformed backup");
  const re = /^\d{4}-\d{2}-\d{2}/;
  return {
    temps: d.temps.filter(function (t) { return t && re.test(t.ts) && typeof t.f === "number"; })
      .map(function (t) { return { id: String(t.id), ts: String(t.ts).slice(0, 16), f: Math.round(t.f * 100) / 100 }; }),
    periods: d.periods.filter(function (p) { return p && re.test(p.start); })
      .map(function (p) { return { start: p.start.slice(0, 10), end: p.end ? String(p.end).slice(0, 10) : null }; }),
  };
}

function meta_() {
  const p = PropertiesService.getScriptProperties();
  return {
    lastBackup: p.getProperty("LAST_BACKUP"),
    temps: Number(p.getProperty("COUNT_TEMPS") || 0),
    periods: Number(p.getProperty("COUNT_PERIODS") || 0),
  };
}

function ensureSheets_() {
  const ss = SpreadsheetApp.getActive();
  let t = ss.getSheetByName("Temperatures");
  if (!t) {
    const first = ss.getSheets()[0];
    t = first && first.getLastRow() === 0 && first.getName() !== RAW_SHEET ? first.setName("Temperatures") : ss.insertSheet("Temperatures");
  }
  if (!ss.getSheetByName("Periods")) ss.insertSheet("Periods");
  let raw = ss.getSheetByName(RAW_SHEET);
  if (!raw) { raw = ss.insertSheet(RAW_SHEET); raw.hideSheet(); }
  return ss;
}

function writeRaw_(json) {
  const raw = ensureSheets_().getSheetByName(RAW_SHEET);
  raw.clear();
  const rows = [];
  for (let i = 0; i < json.length; i += CHUNK) rows.push([json.slice(i, i + CHUNK)]);
  if (rows.length) raw.getRange(1, 1, rows.length, 1).setNumberFormat("@").setValues(rows);
}

function readRaw_() {
  const raw = SpreadsheetApp.getActive().getSheetByName(RAW_SHEET);
  if (!raw || raw.getLastRow() === 0) return null;
  return raw.getRange(1, 1, raw.getLastRow(), 1).getValues().map(function (r) { return r[0]; }).join("");
}

function dayDiff_(a, b) {
  const pa = a.split("-"), pb = b.split("-");
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

function writeTables_(data) {
  const ss = ensureSheets_();
  const starts = data.periods.map(function (p) { return p.start; }).sort();

  const temps = data.temps.slice().sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; });
  const tRows = temps.map(function (t) {
    const day = t.ts.slice(0, 10);
    let start = null;
    for (let i = 0; i < starts.length; i++) if (starts[i] <= day) start = starts[i];
    return [day, t.ts.slice(11, 16), t.f, start ? dayDiff_(start, day) + 1 : ""];
  });
  writeTable_(ss.getSheetByName("Temperatures"), ["Date", "Time", "Temp °F", "Cycle day"], tRows, ["yyyy-mm-dd", "@", "0.0#", "0"]);

  const periods = data.periods.slice().sort(function (a, b) { return a.start < b.start ? -1 : 1; });
  const pRows = periods.map(function (p, i) {
    const next = periods[i + 1];
    return [p.start, p.end || "", p.end ? dayDiff_(p.start, p.end) + 1 : "", next ? dayDiff_(p.start, next.start) : ""];
  });
  writeTable_(ss.getSheetByName("Periods"), ["Start", "End", "Period days", "Cycle length"], pRows, ["yyyy-mm-dd", "yyyy-mm-dd", "0", "0"]);
}

function writeTable_(sheet, header, rows, formats) {
  sheet.clearContents();
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight("bold");
  sheet.setFrozenRows(1);
  if (rows.length) {
    const r = sheet.getRange(2, 1, rows.length, header.length);
    r.setNumberFormats(rows.map(function () { return formats; }));
    r.setValues(rows);
  }
}

function newKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
}
