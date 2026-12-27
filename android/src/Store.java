package io.github.jimbosbagoftricks.basal;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/** Readings waiting to be copied into the log, plus the connection history. Everything is committed to disk before returning. */
final class Store {
    private static final Object LOCK = new Object();
    private static final int MAX_EVENTS = 200;
    private final SharedPreferences prefs;

    Store(Context context) { prefs = context.getApplicationContext().getSharedPreferences("thermometer", Context.MODE_PRIVATE); }

    boolean enabled() { return prefs.getBoolean("enabled", false); }
    void enabled(boolean on) { prefs.edit().putBoolean("enabled", on).commit(); }
    boolean unitSet() { return prefs.getBoolean("unitF", false); }
    void unitSet(boolean on) { prefs.edit().putBoolean("unitF", on).commit(); }

    /** The page hands over its log and backup link after every change, for backups while it is closed. */
    boolean mirror(String url, String data) { return prefs.edit().putString("backupUrl", url).putString("mirror", data).commit(); }
    String backupUrl() { return prefs.getString("backupUrl", ""); }
    String mirror() { return prefs.getString("mirror", ""); }

    static String localTime(long millis) { return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US).format(new Date(millis)); }

    /** Queues readings not already seen; returns how many were new, or -1 if they could not be written. */
    int add(List<Protocol.Reading> readings) {
        synchronized (LOCK) {
            try {
                JSONArray queue = array("queue"), seen = array("seen");
                int added = 0;
                for (Protocol.Reading r : readings) {
                    if (!Protocol.plausible(r.f) || contains(seen, r.key())) continue;
                    seen.put(r.key());
                    long now = System.currentTimeMillis();
                    queue.put(new JSONObject().put("id", "t-" + UUID.randomUUID()).put("f", r.f)
                        .put("ts", r.clockOk ? r.ts : localTime(now)).put("review", !r.clockOk));
                    added++;
                }
                if (added == 0) return 0;
                return prefs.edit().putString("queue", queue.toString()).putString("seen", seen.toString()).commit() ? added : -1;
            } catch (JSONException e) { return -1; }
        }
    }

    /** Once the thermometer has dropped its records it can no longer re-send them. */
    void forgetSeen() { synchronized (LOCK) { prefs.edit().remove("seen").commit(); } }

    String queue() { synchronized (LOCK) { return array("queue").toString(); } }

    boolean remove(String id) {
        synchronized (LOCK) {
            JSONArray old = array("queue"), keep = new JSONArray();
            for (int i = 0; i < old.length(); i++) if (!id.equals(old.optJSONObject(i).optString("id"))) keep.put(old.opt(i));
            return prefs.edit().putString("queue", keep.toString()).commit();
        }
    }

    void event(String text) {
        synchronized (LOCK) {
            JSONArray old = array("events"), next = new JSONArray();
            for (int i = Math.max(0, old.length() - MAX_EVENTS + 1); i < old.length(); i++) next.put(old.opt(i));
            try { next.put(new JSONObject().put("t", System.currentTimeMillis()).put("m", text)); } catch (JSONException ignored) { }
            prefs.edit().putString("events", next.toString()).commit();
        }
    }
    JSONArray events() { synchronized (LOCK) { return array("events"); } }

    private JSONArray array(String key) {
        try { return new JSONArray(prefs.getString(key, "[]")); } catch (JSONException e) { return new JSONArray(); }
    }
    private static boolean contains(JSONArray a, String s) {
        for (int i = 0; i < a.length(); i++) if (s.equals(a.optString(i))) return true;
        return false;
    }
}
