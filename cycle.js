// Pure cycle / temperature logic. No DOM — imported by app.js and by tests.
// Dates are local calendar days as "YYYY-MM-DD"; timestamps are local "YYYY-MM-DDTHH:MM".

export const DEFAULT_CYCLE = 28;
export const DEFAULT_LUTEAL = 14;
const MAX_CYCLES_FOR_AVG = 6;

// ---------- date helpers ----------
export function ymd(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function today() { return ymd(new Date()); }
function toUTC(s) { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d); }
export function diffDays(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); } // b - a
export function addDays(s, n) {
  const t = new Date(toUTC(s) + n * 86400000);
  const p = (x) => String(x).padStart(2, "0");
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const EPS = 1e-9; // readings are 0.01 °F values; guard float noise in comparisons

// ---------- periods ----------
export function sortedPeriods(periods) {
  return [...periods].sort((a, b) => a.start.localeCompare(b.start));
}

// Is `day` inside a logged period? An open period (no end) runs through today.
export function inPeriod(periods, day, now = today()) {
  return periods.some((p) => day >= p.start && day <= (p.end || (now >= p.start ? now : p.start)));
}

// Completed cycles: from one period start to the day before the next.
export function cycles(periods) {
  const ps = sortedPeriods(periods);
  const out = [];
  for (let i = 0; i < ps.length; i++) {
    const start = ps[i].start;
    const next = ps[i + 1] ? ps[i + 1].start : null;
    out.push({ start, nextStart: next, length: next ? diffDays(start, next) : null, period: ps[i] });
  }
  return out;
}

// ---------- temperatures ----------
// One basal reading per day: the earliest reading of that day (waking temp).
export function dailyBBT(temps) {
  const byDay = new Map();
  for (const t of temps) {
    const d = t.ts.slice(0, 10);
    const cur = byDay.get(d);
    if (!cur || t.ts < cur.ts) byDay.set(d, t);
  }
  return [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, t]) => ({ day, f: t.f }));
}

// Thermal shift detection ("3 over 6"): three consecutive daily temps above the
// coverline (highest of the previous 6 days), the third at least 0.2°F above it.
// If the third falls short, a fourth temp above the coverline also confirms.
// Ovulation is estimated as the last low day (the day before the first high temp).
// `series` is [{day, f}] for one cycle, sorted. Gaps of a day are tolerated.
export function detectShift(series) {
  for (let i = 6; i < series.length; i++) {
    const prev = series.slice(i - 6, i);
    // require the six low temps to span ≤ 9 calendar days (allows a few missed mornings)
    if (diffDays(prev[0].day, series[i].day) > 9) continue;
    const cover = Math.max(...prev.map((p) => p.f));
    const highs = series.slice(i, i + 4);
    if (highs.length < 3) return null;
    if (!highs.slice(0, 3).every((h) => h.f > cover)) continue;
    const confirmed =
      highs[2].f >= cover + 0.2 - EPS || (highs.length >= 4 && highs[3].f > cover);
    if (!confirmed) continue;
    const confirmIdx = highs[2].f >= cover + 0.2 - EPS ? i + 2 : i + 3;
    return {
      ovulationDay: addDays(series[i].day, -1),
      firstHighDay: series[i].day,
      confirmedDay: series[confirmIdx].day,
      coverline: round2(cover),
    };
  }
  return null;
}

// ---------- analysis ----------
export function analyze({ temps, periods }, now = today()) {
  const bbt = dailyBBT(temps);
  const cyc = cycles(periods);

  // Per-cycle detail with thermal shift
  const detail = cyc.map((c) => {
    const end = c.nextStart ? addDays(c.nextStart, -1) : now;
    const series = bbt.filter((t) => t.day >= c.start && t.day <= end);
    const shift = detectShift(series);
    const ovDay = shift ? shift.ovulationDay : null;
    return {
      ...c,
      end,
      readings: series.length,
      shift,
      ovulationCycleDay: ovDay ? diffDays(c.start, ovDay) + 1 : null,
      // days after ovulation up to the last day before the next period
      luteal: ovDay && c.nextStart ? diffDays(ovDay, c.nextStart) - 1 : null,
    };
  });

  const completed = detail.filter((c) => c.length != null);
  const recentLengths = completed.slice(-MAX_CYCLES_FOR_AVG).map((c) => c.length);
  const avgCycle = recentLengths.length ? mean(recentLengths) : DEFAULT_CYCLE;
  const cycleRange = recentLengths.length
    ? [Math.min(...recentLengths), Math.max(...recentLengths)]
    : null;

  const luteals = completed.filter((c) => c.luteal != null && c.luteal >= 7 && c.luteal <= 20)
    .slice(-MAX_CYCLES_FOR_AVG).map((c) => c.luteal);
  const avgLuteal = luteals.length ? mean(luteals) : null;

  const ovDays = detail.filter((c) => c.ovulationCycleDay != null)
    .slice(-MAX_CYCLES_FOR_AVG).map((c) => c.ovulationCycleDay);
  const avgOvDay = ovDays.length ? mean(ovDays) : null;

  const current = detail.length ? detail[detail.length - 1] : null;
  let prediction = null;
  if (current) {
    const nextPeriod = addDays(current.start, Math.round(avgCycle));
    const cycleDay = diffDays(current.start, now) + 1;

    // Boilerplate: a 14-day luteal phase before the expected period (CD14 in a 28-day cycle).
    const stdOv = addDays(nextPeriod, -DEFAULT_LUTEAL - 1);
    const standard = { ovulation: stdOv, fertileStart: addDays(stdOv, -5), fertileEnd: addDays(stdOv, 1) };

    // Personal: blend her own luteal length and her own typical ovulation day.
    let personal = null;
    if (avgLuteal != null || avgOvDay != null) {
      const fromLuteal = avgLuteal != null ? diffDays(current.start, nextPeriod) - avgLuteal - 1 : null;
      const fromOvDay = avgOvDay != null ? avgOvDay - 1 : null;
      const offs = [fromLuteal, fromOvDay].filter((x) => x != null);
      const pOv = addDays(current.start, Math.round(mean(offs)));
      personal = {
        ovulation: pOv, fertileStart: addDays(pOv, -5), fertileEnd: addDays(pOv, 1),
        basedOn: Math.max(luteals.length, ovDays.length),
      };
    }

    // If this cycle's shift is already confirmed, that beats any prediction.
    let confirmed = null;
    let periodFromShift = null;
    if (current.shift) {
      confirmed = current.shift;
      periodFromShift = addDays(current.shift.ovulationDay, Math.round(avgLuteal ?? DEFAULT_LUTEAL) + 1);
    }

    prediction = {
      cycleStart: current.start, cycleDay, nextPeriod: periodFromShift || nextPeriod,
      nextPeriodByCalendar: nextPeriod, standard, personal, confirmed,
    };
  }

  return {
    bbt, cycles: detail, avgCycle: round1(avgCycle), cycleRange, cyclesUsed: recentLengths.length,
    avgLuteal: avgLuteal != null ? round1(avgLuteal) : null, lutealSamples: luteals.length,
    avgOvDay: avgOvDay != null ? round1(avgOvDay) : null, ovDaySamples: ovDays,
    prediction,
  };
}
