package io.github.jimbosbagoftricks.basal;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.drawable.Icon;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.PowerManager;
import android.os.SystemClock;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.GregorianCalendar;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Listens all night for the thermometer switching on. When it appears: connect, fetch its stored
 * readings, save them, acknowledge them, set its clock, disconnect, and go back to listening.
 * The thermometer only offers a new reading on a fresh connection, so the link is never held open.
 */
@SuppressLint("MissingPermission")
public final class ThermometerService extends Service {
    private static final UUID SERVICE = uuid("1809"), TEMPERATURE = uuid("2a1c"), COMMAND = uuid("3033"),
        CLOCK = uuid("3031"), UNIT = uuid("3034"), CCC = uuid("2902");
    private static final String STATUS_CHANNEL = "listening", READING_CHANNEL = "readings", ALERT_CHANNEL = "problems";
    private static final int STATUS_ID = 1, READING_ID = 2, ALERT_ID = 3;
    private static final long SCAN_RESTART = 20 * 60_000L, AFTER_READING = 60_000L, AFTER_EMPTY = 20_000L,
        AWAY = 90_000L, FOUND_AT_ONCE = 30_000L, SETTLED = 5 * 60_000L, AFTER_SETTLED = 5 * 60_000L;
    private static final long[] BACKUP_RETRY = {60_000L, 10 * 60_000L, 30 * 60_000L, 60 * 60_000L};
    static volatile String status = "Off", problem = "";
    static volatile Runnable listener;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Store store;
    private BluetoothAdapter adapter;
    private BluetoothLeScanner scanner;
    private PowerManager.WakeLock wake;
    private Session session;
    private boolean started;
    private long lastContact = -AWAY, onSince, scanSince;
    private boolean newVisit;

    private static UUID uuid(String s) { return UUID.fromString("0000" + s + "-0000-1000-8000-00805f9b34fb"); }

    static boolean permitted(Context c) {
        return c.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
            && c.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }
    static void startIfEnabled(Context c) {
        if (!new Store(c).enabled() || !permitted(c)) return;
        try { c.startForegroundService(new Intent(c, ThermometerService.class)); }
        catch (RuntimeException e) {
            new Store(c).event("Android blocked listening from starting; open Basal to resume");
            alert(c, "Basal isn’t listening for the thermometer", "Tap to open Basal and start it again.", null);
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        store = new Store(this);
        adapter = ((BluetoothManager) getSystemService(BLUETOOTH_SERVICE)).getAdapter();
        wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "basal:thermometer");
        wake.setReferenceCounted(false);
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(STATUS_CHANNEL, "Listening for thermometer", NotificationManager.IMPORTANCE_LOW));
        NotificationChannel readings = new NotificationChannel(READING_CHANNEL, "Saved readings", NotificationManager.IMPORTANCE_LOW);
        nm.createNotificationChannel(readings);
        problem = "";
        registerReceiver(bluetooth, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), RECEIVER_EXPORTED);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!permitted(this)) { stopSelf(); return START_NOT_STICKY; }
        startForeground(STATUS_ID, notification(status), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        BootReceiver.scheduleEvening(this);
        scheduleTick();
        if (started && intent != null && TICK.equals(intent.getAction())) { tick(); return START_STICKY; }
        getSystemService(NotificationManager.class).cancel(ALERT_ID);
        if (started && !adapter.isEnabled()) main.post(bluetoothAlert); // evening check, or the app was opened
        if (!started) { started = true; store.event("Listening started"); scan(); }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        getSystemService(AlarmManager.class).cancel(tickIntent());
        if (session != null) session.close();
        stopScan();
        unregisterReceiver(bluetooth);
        backups.shutdown();
        if (wake.isHeld()) wake.release();
        if (started) store.event("Listening stopped");
        getSystemService(NotificationManager.class).cancel(ALERT_ID);
        status = "Off"; problem = "";
        changed();
        super.onDestroy();
    }

    private final BroadcastReceiver bluetooth = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            int state = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1);
            if (state == BluetoothAdapter.STATE_ON) {
                store.event("Bluetooth on");
                scan();
            }
            else if (state == BluetoothAdapter.STATE_OFF) {
                store.event("Bluetooth off");
                if (session != null) session.end("Bluetooth turned off", AFTER_EMPTY);
                scanner = null;
                bluetoothOff();
            }
        }
    };

    // ---- scanning ----
    private final Runnable rescan = this::scan;

    /*
     * Handler delays stop counting while the phone sleeps. Short waits therefore hold a wake lock, and a
     * regular alarm, which does wake the phone, renews the scan and runs anything that is overdue.
     */
    private static final String TICK = "io.github.jimbosbagoftricks.basal.TICK";
    private PendingIntent tickIntent() {
        return PendingIntent.getService(this, 2, new Intent(this, ThermometerService.class).setAction(TICK),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
    private void scheduleTick() {
        getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + SCAN_RESTART, tickIntent());
    }
    private void tick() {
        if (session == null && adapter.isEnabled()) { wake.acquire(10_000); scan(); } // Bluetooth off: already warned
        if (backupDue > 0 && SystemClock.elapsedRealtime() >= backupDue) { main.removeCallbacks(backupRetry); backupRetry.run(); }
    }
    private void scan() {
        main.removeCallbacks(rescan);
        if (session != null) return;
        if (scanner == null) scanSince = SystemClock.elapsedRealtime(); // renewing a running scan keeps its start
        stopScan();
        if (adapter == null || !adapter.isEnabled()) { bluetoothOff(); return; }
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { main.postDelayed(rescan, 30_000); return; }
        // A filter is required for results while the screen is off.
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build();
        scanner.startScan(Collections.singletonList(filter), new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_POWER).build(), scanCallback);
        main.removeCallbacks(bluetoothAlert);
        if (scanFailures == 0) clearProblem();
        show("Listening for the thermometer");
        wake.acquire(2_000); // let the scan reach the Bluetooth chip, which wakes the phone on a match
    }
    private void bluetoothOff() {
        problem = "Bluetooth is off, so readings won’t be saved automatically.";
        show("Bluetooth is off. Turn it on to catch readings.");
        main.removeCallbacks(bluetoothAlert);
        wake.acquire(35_000);
        main.postDelayed(bluetoothAlert, 30_000); // not for a quick off and on
    }
    private final Runnable bluetoothAlert = () -> {
        if (adapter.isEnabled()) return;
        alert(this, "Bluetooth is off", "Basal can’t save thermometer readings until it’s back on.",
            new Notification.Action.Builder(icon(), "Turn on", PendingIntent.getActivity(this, 1,
                new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), PendingIntent.FLAG_IMMUTABLE)).build());
    };
    private void clearProblem() {
        problem = "";
        getSystemService(NotificationManager.class).cancel(ALERT_ID);
    }
    private static void alert(Context c, String title, String text, Notification.Action action) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(ALERT_CHANNEL, "Problems that stop readings", NotificationManager.IMPORTANCE_HIGH));
        Notification.Builder b = builder(c, ALERT_CHANNEL).setContentTitle(title).setContentText(text).setAutoCancel(true);
        if (action != null) b.addAction(action);
        nm.notify(ALERT_ID, b.build());
    }

    // ---- backup ----
    private final ExecutorService backups = Executors.newSingleThreadExecutor();
    private long backupDue;
    private int backupAttempt;
    private final Runnable backupRetry = () -> { backupDue = 0; backUp(backupAttempt); };
    private void backUp(int attempt) {
        if (backups.isShutdown() || !Backup.configured(store)) return;
        PowerManager.WakeLock lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "basal:backup");
        lock.acquire(60_000);
        backups.execute(() -> {
            String error = Backup.send(this);
            main.post(() -> {
                if (error == null) store.event("Backed up");
                else if (attempt < BACKUP_RETRY.length) { if (attempt == 0) store.event("Backup waiting (" + error + ")"); 
                    backupAttempt = attempt + 1;
                    backupDue = SystemClock.elapsedRealtime() + BACKUP_RETRY[attempt];
                    main.removeCallbacks(backupRetry);
                    main.postDelayed(backupRetry, BACKUP_RETRY[attempt]);
                }
                else store.event("Backup failed (" + error + "); it will run when Basal is opened");
                if (lock.isHeld()) lock.release();
                changed();
            });
        });
    }

    private int scanFailures;
    private void stopScan() {
        if (scanner != null && adapter.isEnabled()) try { scanner.stopScan(scanCallback); } catch (RuntimeException ignored) { }
        scanner = null;
    }
    private final ScanCallback scanCallback = new ScanCallback() {
        @Override public void onScanResult(int type, ScanResult result) {
            scanFailures = 0;
            String name = result.getScanRecord() == null ? null : result.getScanRecord().getDeviceName();
            if (name == null || !name.startsWith("Thermometer")) return;
            BluetoothDevice device = result.getDevice();
            main.post(() -> { if (session == null && scanner != null) begin(device); });
        }
        @Override public void onScanFailed(int code) {
            main.post(() -> {
                store.event("Scan failed (" + code + "), retrying");
                if (++scanFailures == 3) {
                    problem = "Bluetooth isn’t working properly. Turn it off and on, or restart the phone.";
                    alert(ThermometerService.this, "Basal can’t listen for the thermometer", "Turn Bluetooth off and on, or restart the phone.", null);
                }
                show("Bluetooth scan failed, retrying");
                main.removeCallbacks(rescan);
                main.postDelayed(rescan, 60_000);
            });
        }
    };

    private void begin(BluetoothDevice device) {
        main.removeCallbacks(rescan);
        stopScan();
        wake.acquire(60_000);
        // It stays on for minutes and is re-checked for a finished reading; that is one visit, not many.
        long now = SystemClock.elapsedRealtime();
        // Left on, it is found again within seconds of listening; found later, it was off in between.
        newVisit = now - scanSince > FOUND_AT_ONCE || now - lastContact > AWAY + (now - onSince > SETTLED ? AFTER_SETTLED : 0);
        if (newVisit) { onSince = now; store.event("Thermometer turned on"); }
        show("Thermometer found, connecting");
        session = new Session(device);
    }

    // ---- one connection ----
    private final class Session extends BluetoothGattCallback {
        private final ArrayDeque<Runnable> steps = new ArrayDeque<>();
        private final List<Protocol.Reading> received = new ArrayList<>();
        private final BluetoothGatt gatt;
        private BluetoothGattService service;
        private boolean requested, stored, acknowledging, finishing, closed;
        private long next = AFTER_EMPTY, connectedAt;
        private int attempts;

        Session(BluetoothDevice device) {
            main.postDelayed(timeout, 45_000);
            gatt = device.connectGatt(ThermometerService.this, false, this, BluetoothDevice.TRANSPORT_LE);
            if (gatt == null) main.post(() -> end("Could not connect", AFTER_EMPTY));
        }
        private final Runnable timeout = () -> end("No answer from the thermometer", AFTER_EMPTY);
        private final Runnable stalled = () -> {
            if (!received.isEmpty() && attempts < 3) { received.clear(); fetch(); return; }
            if (!received.isEmpty()) { save(); store.event("Got " + received.size() + " of " + received.get(0).total + " stored readings; the rest stay on the thermometer"); }
            else if (newVisit) store.event("No finished reading yet");
            finish();
        };

        @Override public void onConnectionStateChange(BluetoothGatt g, int code, int state) {
            main.post(() -> {
                if (closed) return;
                if (state == BluetoothProfile.STATE_CONNECTED && code == BluetoothGatt.GATT_SUCCESS) {
                    if (newVisit) store.event("Connected");
                    show("Connected to the thermometer");
                    connectedAt = SystemClock.elapsedRealtime();
                    if (!gatt.discoverServices()) end("Could not read the thermometer", AFTER_EMPTY);
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                    if (!received.isEmpty()) save();
                    end(finishing ? "Disconnected" : "Connection lost (" + code + ")", next);
                }
            });
        }
        @Override public void onServicesDiscovered(BluetoothGatt g, int code) {
            main.post(() -> {
                service = gatt.getService(SERVICE);
                if (code != BluetoothGatt.GATT_SUCCESS || service == null || service.getCharacteristic(TEMPERATURE) == null
                        || service.getCharacteristic(COMMAND) == null) { end("Not a supported thermometer", 10 * 60_000L); return; }
                steps.add(() -> subscribe(TEMPERATURE));
                steps.add(() -> subscribe(COMMAND));
                steps.add(this::fetch);
                step();
            });
        }
        /**
         * The thermometer sends stored records about 100 ms apart but asks for a 195 ms link roughly
         * 3 s after connecting, and then every record after the first is lost. Wait that out, ask
         * Android for a fast link, and only then request the records.
         */
        private void fetch() {
            attempts++;
            long wait = Math.max(0, connectedAt + 4_000 - SystemClock.elapsedRealtime());
            main.postDelayed(() -> { if (!closed) gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH); }, wait);
            main.postDelayed(() -> {
                if (closed) return;
                requested = true;
                write(COMMAND, Protocol.request());
                main.postDelayed(stalled, 5_000);
            }, wait + 1_500);
        }
        private void step() { Runnable r = steps.poll(); if (r != null && !closed) r.run(); }
        private void subscribe(UUID id) {
            BluetoothGattCharacteristic c = service.getCharacteristic(id);
            gatt.setCharacteristicNotification(c, true);
            BluetoothGattDescriptor d = c.getDescriptor(CCC);
            if (d == null) { step(); return; }
            byte[] on = BluetoothGattDescriptor.ENABLE_INDICATION_VALUE;
            if (android.os.Build.VERSION.SDK_INT >= 33) gatt.writeDescriptor(d, on);
            else { d.setValue(on); gatt.writeDescriptor(d); }
        }
        private void write(UUID id, byte[] value) {
            BluetoothGattCharacteristic c = service.getCharacteristic(id);
            if (c == null) { step(); return; }
            int type = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
            if (android.os.Build.VERSION.SDK_INT >= 33) gatt.writeCharacteristic(c, value, type);
            else { c.setWriteType(type); c.setValue(value); gatt.writeCharacteristic(c); }
        }
        @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int code) { main.post(this::step); }
        @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int code) {
            main.post(() -> {
                if (code != BluetoothGatt.GATT_SUCCESS) store.event("Thermometer refused a command (" + code + ")");
                else if (UNIT.equals(c.getUuid())) store.unitSet(true);
                step();
            });
        }
        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) { incoming(c.getUuid(), value.clone()); }
        @SuppressWarnings("deprecation")
        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (android.os.Build.VERSION.SDK_INT < 33) incoming(c.getUuid(), c.getValue().clone());
        }
        private void incoming(UUID id, byte[] value) {
            main.post(() -> {
                if (closed || finishing) return;
                if (TEMPERATURE.equals(id)) {
                    if (acknowledging) return;
                    Protocol.Reading r = Protocol.parse(value, System.currentTimeMillis());
                    if (r == null) { store.event("Unrecognized data from the thermometer"); return; }
                    received.add(r);
                    main.removeCallbacks(stalled);
                    if (!r.last) { main.postDelayed(stalled, 3_000); return; }
                    if (!save()) { end("Could not save the reading; it stays on the thermometer", AFTER_EMPTY); return; }
                    acknowledging = true;
                    write(COMMAND, Protocol.acknowledge(received.size()));
                    main.postDelayed(this::finish, 3_000);
                } else if (COMMAND.equals(id) && requested) {
                    int s = Protocol.replyStatus(value);
                    if (s < 0) return;
                    if (acknowledging) {
                        if (Protocol.accepted(s)) store.forgetSeen(); else store.event("Thermometer kept its copy (" + s + ")");
                        finish();
                    } else if (received.isEmpty()) { main.removeCallbacks(stalled); if (newVisit) store.event("No finished reading yet"); finish(); }
                }
            });
        }
        /** Writes to disk before anything is acknowledged. */
        private boolean save() {
            if (stored) return true;
            int added = store.add(received);
            if (added < 0) return false;
            stored = true;
            if (added > 0) {
                next = AFTER_READING;
                Protocol.Reading r = received.get(received.size() - 1);
                String text = String.format(Locale.US, "%.2f °F", r.f);
                store.event(added == 1 ? "Saved " + text : "Saved " + added + " readings, latest " + text);
                getSystemService(NotificationManager.class).notify(READING_ID, builder(ThermometerService.this, READING_CHANNEL)
                    .setContentTitle(text + " saved").setContentText(r.clockOk ? "From the thermometer" : "Open Basal to confirm the time").setAutoCancel(true).build());
                changed();
                backUp(0);
            }
            return true;
        }
        private void finish() {
            if (finishing || closed) return;
            finishing = true;
            main.removeCallbacks(stalled);
            steps.clear();
            steps.add(() -> write(CLOCK, Protocol.clock(new GregorianCalendar())));
            if (!store.unitSet()) steps.add(() -> write(UNIT, Protocol.fahrenheit()));
            steps.add(() -> gatt.disconnect());
            step();
            main.postDelayed(() -> end("Disconnected", next), 5_000);
        }
        void end(String why, long delay) {
            if (closed) return;
            if (!finishing || newVisit) store.event(why);
            lastContact = SystemClock.elapsedRealtime();
            close();
            session = null;
            show("Waiting to check the thermometer again");
            // Left on for a while: check less often so reconnecting doesn't keep it awake.
            long wait = lastContact - onSince > SETTLED ? Math.max(delay, AFTER_SETTLED) : delay;
            wake.acquire(wait + 5_000); // scan() shortens this; without it the wait would pause in deep sleep
            main.postDelayed(rescan, wait);
        }
        void close() { closed = true; main.removeCallbacks(timeout); main.removeCallbacks(stalled); if (gatt != null) { gatt.disconnect(); gatt.close(); } }
    }

    // ---- notification ----
    private void show(String text) {
        status = text;
        getSystemService(NotificationManager.class).notify(STATUS_ID, notification(text));
        changed();
    }
    private static void changed() { Runnable l = listener; if (l != null) l.run(); }
    private Notification notification(String text) {
        return builder(this, STATUS_CHANNEL).setContentTitle("Basal").setContentText(text).setOngoing(true)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE).build();
    }
    private static Notification.Builder builder(Context c, String channel) {
        return new Notification.Builder(c, channel).setSmallIcon(icon()).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), PendingIntent.FLAG_IMMUTABLE));
    }
    private static Icon icon() {
        Bitmap b = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(Color.WHITE);
        c.drawRoundRect(38, 8, 58, 66, 10, 10, p);
        c.drawCircle(48, 70, 18, p);
        return Icon.createWithBitmap(b);
    }
}
