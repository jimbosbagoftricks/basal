import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, diffDays, dailyBBT, detectShift, analyze, inPeriod } from "../cycle.js";

// Build a synthetic cycle: lows until ovDay (cycle day), highs after.
function synthCycle(start, length, ovCycleDay, low = 97.2, high = 97.8) {
  const temps = [];
  for (let d = 0; d < length; d++) {
    const day = addDays(start, d);
    const f = d + 1 <= ovCycleDay ? low + ((d % 3) - 1) * 0.1 : high + ((d % 2) * 0.1);
    temps.push({ id: `${day}a`, ts: `${day}T06:30`, f: Math.round(f * 10) / 10 });
  }
  return temps;
}

test("date helpers", () => {
  assert.equal(addDays("2026-02-27", 2), "2026-03-01");
  assert.equal(diffDays("2026-12-30", "2027-01-02"), 3);
});

test("dailyBBT keeps earliest reading of each day", () => {
  const r = dailyBBT([
    { ts: "2026-01-01T09:00", f: 98.4 },
    { ts: "2026-01-01T06:10", f: 97.3 },
    { ts: "2026-01-02T06:00", f: 97.4 },
  ]);
  assert.deepEqual(r, [{ day: "2026-01-01", f: 97.3 }, { day: "2026-01-02", f: 97.4 }]);
});

test("detectShift finds the last low day", () => {
  const t = synthCycle("2026-01-01", 28, 16);
  const s = detectShift(dailyBBT(t));
  assert.ok(s);
  assert.equal(s.ovulationDay, "2026-01-16");
  assert.equal(s.firstHighDay, "2026-01-17");
});

test("detectShift returns null for a flat chart", () => {
  const t = synthCycle("2026-01-01", 28, 40);
  assert.equal(detectShift(dailyBBT(t)), null);
});

test("detectShift needs a 4th high when the 3rd is under +0.2", () => {
  const days = [97.2, 97.3, 97.1, 97.3, 97.2, 97.3, 97.4, 97.4, 97.4];
  const series = days.map((f, i) => ({ day: addDays("2026-01-01", i), f }));
  assert.equal(detectShift(series), null); // only 3 highs, 3rd < cover+0.2
  series.push({ day: addDays("2026-01-01", 9), f: 97.5 });
  assert.equal(detectShift(series).ovulationDay, "2026-01-06");
});

test("defaults with no history: 28-day cycle, ovulation on CD14", () => {
  const a = analyze({ temps: [], periods: [{ start: "2026-03-01", end: "2026-03-05" }] }, "2026-03-03");
  assert.equal(a.prediction.nextPeriod, "2026-03-29");
  assert.equal(a.prediction.standard.ovulation, "2026-03-14"); // CD14
  assert.equal(a.prediction.personal, null);
  assert.equal(a.prediction.cycleDay, 3);
});

test("personal prediction learns a late ovulation / short luteal pattern", () => {
  // Three 30-day cycles, ovulating on cycle day 19 (luteal 11).
  const starts = ["2026-01-01", "2026-01-31", "2026-03-02", "2026-04-01"];
  let temps = [];
  for (let i = 0; i < 3; i++) temps = temps.concat(synthCycle(starts[i], 30, 19));
  const periods = starts.map((s) => ({ start: s, end: addDays(s, 4) }));
  const a = analyze({ temps, periods }, "2026-04-03");
  assert.equal(a.avgCycle, 30);
  assert.equal(a.avgLuteal, 11);
  assert.equal(a.avgOvDay, 19);
  assert.equal(a.prediction.nextPeriod, "2026-05-01");
  assert.equal(a.prediction.standard.ovulation, "2026-04-16"); // 14-day luteal
  assert.equal(a.prediction.personal.ovulation, "2026-04-19"); // her CD19
});

test("inPeriod treats an open period as running through today", () => {
  const ps = [{ start: "2026-05-01", end: null }];
  assert.ok(inPeriod(ps, "2026-05-03", "2026-05-04"));
  assert.ok(!inPeriod(ps, "2026-05-06", "2026-05-04"));
});

test("hundredths: a rise of exactly 0.20 over a 2-decimal coverline confirms", () => {
  const lows = [97.21, 97.33, 97.18, 97.35, 97.27, 97.30];
  const highs = [97.41, 97.46, 97.55];
  const series = [...lows, ...highs].map((f, i) => ({ day: addDays("2026-01-01", i), f }));
  const s = detectShift(series);
  assert.equal(s.coverline, 97.35);
  assert.equal(s.ovulationDay, "2026-01-06");
  assert.equal(s.confirmedDay, "2026-01-09");
});

test("hundredths: 0.19 above coverline is not enough without a 4th high", () => {
  const vals = [97.21, 97.33, 97.18, 97.35, 97.27, 97.30, 97.41, 97.46, 97.54];
  const series = vals.map((f, i) => ({ day: addDays("2026-01-01", i), f }));
  assert.equal(detectShift(series), null);
});
