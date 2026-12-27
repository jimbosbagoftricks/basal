package io.github.jimbosbagoftricks.basal;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;

import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * In-app updates from Basal's public GitHub releases. Downloads are verified (checksum, size,
 * package, newer version, same signing certificate) and installed through PackageInstaller, which
 * normally skips confirmation once the app has installed an update itself.
 */
final class Updater {
    private static final String API = "https://api.github.com/repos/jimbosbagoftricks/basal/releases";
    private static final String VERSION = "[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}";
    private static final long MAX_APK = 32L * 1024 * 1024;

    static final class Release {
        final String versionName; final long assetId; final long size; final String sha256;
        Release(String versionName, long assetId, long size, String sha256) {
            this.versionName = versionName; this.assetId = assetId; this.size = size; this.sha256 = sha256;
        }
    }

    private Updater() {}

    /** Returns the latest release if it is newer than the installed version, otherwise null. */
    static Release latest(String installed) throws Exception {
        HttpsURLConnection c = connect(new URL(API + "/latest"), "application/vnd.github+json");
        try {
            int code = c.getResponseCode();
            if (code == 404) return null; // nothing released yet
            if (code != 200) throw new IOException("GitHub returned " + code);
            JSONObject release = new JSONObject(new String(read(c.getInputStream(), 256 * 1024), StandardCharsets.UTF_8));
            String tag = release.getString("tag_name");
            if (!tag.matches("v" + VERSION) || !installed.matches(VERSION)
                    || release.optBoolean("draft") || release.optBoolean("prerelease")) return null;
            String version = tag.substring(1);
            if (compare(version, installed) <= 0) return null;
            JSONArray assets = release.getJSONArray("assets");
            for (int i = 0; i < assets.length(); i++) {
                JSONObject a = assets.getJSONObject(i);
                if (!a.optString("name").equals("Basal-" + version + ".apk")) continue;
                String digest = a.optString("digest");
                long size = a.optLong("size");
                if (a.optLong("id") > 0 && size > 0 && size <= MAX_APK && digest.matches("sha256:[0-9a-f]{64}")) {
                    return new Release(version, a.getLong("id"), size, digest.substring(7));
                }
            }
            return null;
        } finally { c.disconnect(); }
    }

    static File download(Context context, Release release) throws Exception {
        File dir = new File(context.getCacheDir(), "updates");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("No space for the update");
        File apk = new File(dir, "Basal-" + release.versionName + ".apk");
        HttpsURLConnection c = connect(new URL(API + "/assets/" + release.assetId), "application/octet-stream");
        try {
            int code = c.getResponseCode();
            if (code == 302) {
                URL location = new URL(c.getHeaderField("Location"));
                c.disconnect();
                if (!"https".equals(location.getProtocol())) throw new IOException("Invalid download URL");
                c = connect(location, "application/octet-stream");
                code = c.getResponseCode();
            }
            if (code != 200) throw new IOException("Download failed (" + code + ")");
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                byte[] buffer = new byte[65536];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    total += n;
                    if (total > release.size) throw new IOException("Download larger than expected");
                    hash.update(buffer, 0, n);
                    out.write(buffer, 0, n);
                }
            }
            if (total != release.size || !hex(hash.digest()).equals(release.sha256)) {
                apk.delete();
                throw new IOException("Download did not match the release checksum");
            }
        } finally { c.disconnect(); }
        verify(context, apk, release.versionName);
        return apk;
    }

    @SuppressWarnings("deprecation")
    private static void verify(Context context, File apk, String version) throws Exception {
        PackageManager pm = context.getPackageManager();
        int flags = PackageManager.GET_SIGNATURES;
        PackageInfo current = pm.getPackageInfo(context.getPackageName(), flags);
        PackageInfo incoming = pm.getPackageArchiveInfo(apk.getPath(), flags);
        if (incoming == null || !context.getPackageName().equals(incoming.packageName)
                || !version.equals(incoming.versionName) || incoming.versionCode <= current.versionCode
                || current.signatures == null || !Arrays.equals(current.signatures, incoming.signatures)) {
            throw new IOException("The download is not a newer Basal signed with the same key");
        }
    }

    static void install(Context context, File apk) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(context.getPackageName());
        params.setSize(apk.length());
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                byte[] buffer = new byte[65536];
                int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                session.fsync(out);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(context, id, new Intent(context, InstallResult.class), flags).getIntentSender());
        } catch (IOException | RuntimeException error) {
            installer.abandonSession(id);
            throw error;
        }
    }

    public static final class InstallResult extends BroadcastReceiver {
        @SuppressWarnings("deprecation")
        @Override public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : (Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                Toast.makeText(context, "Update not installed" + (message == null ? "" : ": " + message), Toast.LENGTH_LONG).show();
            }
        }
    }

    private static int compare(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < 3; i++) {
            int order = Integer.compare(Integer.parseInt(x[i]), Integer.parseInt(y[i]));
            if (order != 0) return order;
        }
        return 0;
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
        return out.toString();
    }

    private static byte[] read(InputStream in, int limit) throws IOException {
        try (InputStream input = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int n;
            while ((n = input.read(buffer)) != -1) {
                if (out.size() + n > limit) throw new IOException("Response too large");
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        }
    }

    private static HttpsURLConnection connect(URL url, String accept) throws IOException {
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(7000);
        c.setReadTimeout(20000);
        c.setRequestProperty("Accept", accept);
        c.setRequestProperty("User-Agent", "Basal-Android");
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
        return c;
    }
}
