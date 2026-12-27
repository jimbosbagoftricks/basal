# Basal

A small offline-first PWA for logging waking (basal) body temperature and period dates, with
ovulation prediction that learns from the user's own temperature history.

The working copy lives in the browser's storage on the phone. Optional **cloud backup** sends it
to a private Google Sheet you own after every change (see below). Without it, use ⚙ → **Export
backup**: uninstalling or clearing site data erases the phone's copy.

Not medical advice and not a contraception method.

## Features

- **Calendar home**: logged period days, expected period, fertile window, predicted (dashed) and
  temperature-confirmed (solid) ovulation; each day shows its waking temp. Tap a day to add a
  reading, mark a period start or end, or edit or delete readings.
- **Take temperature**: °F to 0.01° (hundredths), with date and time defaulting to now.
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

## Cloud backup (Google Sheet + Apps Script)

`apps-script/Code.gs` is a small web app attached to a Google Sheet. The app POSTs its full data there
after every change, and also when it's opened if the last backup is over 12 h old. The script keeps
the latest copy for one-tap **Restore** and rewrites readable **Temperatures** and **Periods** tabs.
It refuses a backup that would wipe or sharply shrink a backup of 5 or more records (for example from
a reset phone). The app then shows **Backup paused** with Restore and Overwrite choices. The key is
generated inside the script's properties. It is never in this repo.

Setup, once:
1. Open the Sheet → **Extensions → Apps Script**, replace `Code.gs` with this repo's file, then save.
2. Select `setup` in the function menu and click **Run**, then approve the permissions.
3. **Deploy → New deployment → Web app**: *Execute as* **Me**, *Who has access* **Anyone**, then click **Deploy**.
   Paste the Web app URL it shows into `WEB_APP_URL` at the top of the script and save.
4. Reload the Sheet and choose **Basal → Show backup link**. Open the setup link on the phone in Chrome,
   or paste the backup link into ⚙ → Cloud backup.

After editing `Code.gs` later, use **Deploy → Manage deployments → Edit → New version** so the link stays the same.

## Install / publish (same flow as Chakra Flow)

Served from GitHub Pages on the `gh-pages` branch. Open the URL in Android Chrome, then choose
⋮ → **Add to Home screen / Install app**.

For each publish:

1. Bump `CACHE_NAME` in `service-worker.js` (and `VERSION` in `app.js`).
2. Commit and push `main`, then run `git push origin main:gh-pages`.
3. Open copies show **Update available**. Tap **Update**.

## Android app (thermometer)

The same screens packaged as an Android app, plus a background service that listens all night for an
iKangtai-built Easy@Home EBT-300 (advertised as `ThermometerSensor…`) and saves its readings. Its data
is separate from the web app's: move it once with **Export backup** / **Import backup**.

- `android/src/ThermometerService.java`: scan, connect, fetch, **save, then acknowledge**, set the clock, disconnect.
  A new reading is only offered on a fresh connection, so the link is never held open.
- `android/src/Protocol.java`: service `1809`; `5a 07 06 f2 55 ff ff ff fa` to `3033` requests stored records,
  which arrive on `2a1c` as `flag ? ? whole hundredths yearLE(2) month day hour minute total` in °F (flag `16` = more
  follow, `26` = last). `5a 07 06 f2 <count> ff ff ff fa` acknowledges and clears them. Clock on `3031`, unit on `3034`.
- Records come about 100 ms apart, but the unit asks for a 195 ms link about 3 s after connecting and then loses all but the
  first, so a fast link is requested just before fetching.

Build with `python3 tools/build.py`. To publish: bump both versions in `tools/build.py` and `VERSION` in `app.js`, commit,
push `main`, then run `tools/publish-release`. Installed copies show **Update available**. The signing key lives in
`~/.local/share/basal-signing`; if it is lost, installed copies can't be updated.

## Develop

```bash
tests/run-all                    # every check
python3 -m http.server 8080      # then open http://localhost:8080/
```
