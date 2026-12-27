package io.github.jimbosbagoftricks.basal;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import javax.net.ssl.HttpsURLConnection;

/**
 * Sends the log to the family's backup Sheet as soon as the thermometer delivers a reading, without
 * waiting for the app to be opened. Same request as the page's own backup (see apps-script/Code.gs),
 * and never forced, so the script's guard against shrinking the history still applies.
 */
final class Backup {
    private static final String LINK = "https://script\\.google\\.com/(a/macros/[^/]+|macros)/s/[\\w-]+/exec\\?key=[\\w-]+";

    private Backup() {}

    static boolean configured(Store store) { return store.backupUrl().matches(LINK); }

    /** Blocking. Returns null when the backup was accepted, otherwise a short reason. */
    static String send(Context context) {
        Store store = new Store(context);
        if (!configured(store)) return "not connected";
        try {
            JSONObject answer = new JSONObject(post(store.backupUrl(), new JSONObject().put("action", "backup").put("force", false).put("data", merged(store)).toString()));
            return answer.optBoolean("ok") ? null : answer.optString("message", answer.optString("reason", "refused"));
        } catch (JSONException e) { return "unexpected answer"; }
        catch (IOException e) { return "no connection"; }
    }

    /** The page's last saved log plus readings it has not picked up yet. */
    private static JSONObject merged(Store store) throws JSONException {
        JSONObject data = new JSONObject(store.mirror());
        JSONArray temps = data.getJSONArray("temps"), queue = new JSONArray(store.queue());
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < temps.length(); i++) ids.add(temps.getJSONObject(i).optString("id"));
        for (int i = 0; i < queue.length(); i++) {
            JSONObject q = queue.getJSONObject(i);
            if (!q.optBoolean("review") && ids.add(q.getString("id")))
                temps.put(new JSONObject().put("id", q.getString("id")).put("ts", q.getString("ts")).put("f", q.getDouble("f")));
        }
        return data;
    }

    private static String post(String url, String body) throws IOException {
        HttpsURLConnection c = (HttpsURLConnection) new URL(url).openConnection(); // Apps Script answers through a redirect
        try {
            c.setConnectTimeout(15_000);
            c.setReadTimeout(30_000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "text/plain;charset=utf-8");
            try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream text = new ByteArrayOutputStream()) {
                byte[] b = new byte[4096];
                for (int n; (n = in.read(b)) != -1 && text.size() < 65_536; ) text.write(b, 0, n);
                return text.toString("UTF-8");
            }
        } finally { c.disconnect(); }
    }
}
