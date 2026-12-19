# Basal

A small offline-first PWA for logging waking (basal) body temperature and period dates, with
ovulation prediction that learns from the user's own temperature history.

All data lives in the browser's storage on the phone. Nothing is sent anywhere. Use
⚙ → **Export backup** regularly; uninstalling or clearing site data erases it.

Not medical advice and not a contraception method.

## Features

- **Calendar home**: logged period days, expected period, fertile window, predicted (dashed) and
  temperature-confirmed (solid) ovulation; each day shows its waking temp. Tap a day to add a
  reading, mark a period start or end, or edit or delete readings.
- **Take temperature**: °F to 0.1°, with date and time defaulting to now.
- **Period started / ended**: one tap for today; any past day can be marked from the calendar.
- **Graph**: per-cycle chart by cycle day, with period shading, coverline and estimated ovulation, and
  a list of readings below.
- **Ovulation insights**: compares the standard prediction (14-day luteal phase) with a prediction
  from her own pattern (average luteal length and the cycle day ovulation was confirmed in past cycles).
  Also shows cycle history.

## How ovulation is detected (`cycle.js`)

- One basal value per day: the earliest reading of that day.
- "3 over 6": three consecutive temps above the highest of the previous six (coverline); the
  third must be ≥ coverline + 0.2 °F, or else a fourth temp above the coverline is required.
- Ovulation = the last low day before the rise. Luteal length = days from the day after
  ovulation to the day before the next period.
- Personal prediction = average of (expected period − her mean luteal) and (her mean ovulation cycle
  day), over her last six cycles. If this cycle's rise is already confirmed, the next period date is
  taken from the confirmed ovulation instead.

## Install / publish (same flow as Chakra Flow)

Served from GitHub Pages on the `gh-pages` branch. Open the URL in Android Chrome, then choose
⋮ → **Add to Home screen / Install app**.

For each publish:

1. Bump `CACHE_NAME` in `service-worker.js` (and `VERSION` in `app.js`).
2. Commit and push `main`, then run `git push origin main:gh-pages`.
3. Open copies show **Update available**. Tap **Update**.

## Develop

```bash
npm test                         # logic tests (node --test)
python3 -m http.server 8080      # then open http://localhost:8080/
```
