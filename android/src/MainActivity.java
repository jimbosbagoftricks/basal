package io.github.jimbosbagoftricks.basal;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Hosts the Basal web app from the APK's assets and connects it to the thermometer service. */
public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net", HOME = "https://" + HOST + "/index.html";
    private static final int PERMISSIONS = 1, OPEN_FILE = 2, SAVE_FILE = 3;
    private static final ExecutorService UPDATES = Executors.newSingleThreadExecutor();
    private static long lastCheck = -600_000;
    private static Updater.Release awaitingPermission;
    private WebView web;
    private Button banner;
    private Updater.Release available;
    private boolean busy;
    private ValueCallback<Uri[]> chooser;
    private String pendingSave;
    private Store store;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override public void onCreate(Bundle saved) {
        setTheme(android.R.style.Theme_DeviceDefault_DayNight);
        super.onCreate(saved);
        if (getActionBar() != null) getActionBar().hide();
        store = new Store(this);
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int background = dark ? Color.rgb(20, 16, 22) : Color.rgb(251, 246, 243);

        web = new WebView(this);
        web.setBackgroundColor(background);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                return HOST.equals(url.getHost()) ? asset(url.getPath()) : null; // others: the cloud backup only
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOST.equals(request.getUrl().getHost()); // the bridge is never exposed to another site
            }
            @Override public void onPageFinished(WebView view, String url) { notifyPage(); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), OPEN_FILE);
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "BasalNative");

        banner = new Button(this);
        banner.setAllCaps(false);
        banner.setVisibility(View.GONE);
        banner.setOnClickListener(v -> startUpdate());
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(background);
        root.addView(banner, new LinearLayout.LayoutParams(-1, -2));
        root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(root);
        WindowInsetsController controller = getWindow().getInsetsController();
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : light, light);
        web.loadUrl(HOME);
    }

    private WebResourceResponse asset(String path) {
        String name = path == null || path.equals("/") ? "index.html" : path.substring(1);
        String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css"
            : name.endsWith(".svg") ? "image/svg+xml" : name.endsWith(".png") ? "image/png" : "application/json";
        try { return new WebResourceResponse(type, type.equals("image/png") ? null : "utf-8", getAssets().open(name)); }
        catch (IOException e) { return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Collections.emptyMap(), new ByteArrayInputStream(new byte[0])); }
    }

    @Override protected void onResume() {
        super.onResume();
        ThermometerService.listener = () -> runOnUiThread(this::notifyPage);
        ThermometerService.startIfEnabled(this);
        notifyPage();
        Updater.Release pending = awaitingPermission;
        if (pending != null && getPackageManager().canRequestPackageInstalls()) {
            awaitingPermission = null; available = pending; startUpdate();
        } else if (SystemClock.elapsedRealtime() - lastCheck > 600_000) check(false);
    }
    @Override protected void onPause() { ThermometerService.listener = null; super.onPause(); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }

    private void notifyPage() { web.evaluateJavascript("window.basalNativeChanged && window.basalNativeChanged()", null); }
    private void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    // ---- called from the page (on a WebView thread) ----
    private final class Bridge {
        @JavascriptInterface public String queue() { return store.queue(); }
        @JavascriptInterface public boolean remove(String id) { return store.remove(id); }
        @JavascriptInterface public String state() {
            try {
                return new JSONObject().put("enabled", store.enabled()).put("status", ThermometerService.status).put("problem", ThermometerService.problem)
                    .put("battery", getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()))
                    .put("version", installedVersion()).put("events", store.events()).toString();
            } catch (JSONException e) { return "{}"; }
        }
        @JavascriptInterface public boolean mirror(String url, String data) { return store.mirror(url, data); }
        @JavascriptInterface public void enableBluetooth() {
            runOnUiThread(() -> startActivity(new Intent(android.bluetooth.BluetoothAdapter.ACTION_REQUEST_ENABLE)));
        }
        @JavascriptInterface public void listen(boolean on) { runOnUiThread(() -> setListening(on)); }
        @SuppressLint("BatteryLife")
        @JavascriptInterface public void allowBackground() {
            runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))));
        }
        @JavascriptInterface public void checkForUpdates() { runOnUiThread(() -> check(true)); }
        @JavascriptInterface public void saveFile(String name, String text, String type) {
            runOnUiThread(() -> {
                pendingSave = text;
                startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name), SAVE_FILE);
            });
        }
    }

    private void setListening(boolean on) {
        if (!on) { store.enabled(false); stopService(new Intent(this, ThermometerService.class)); notifyPage(); return; }
        if (!ThermometerService.permitted(this)) {
            List<String> ask = new ArrayList<>(List.of(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT));
            if (android.os.Build.VERSION.SDK_INT >= 33) ask.add(Manifest.permission.POST_NOTIFICATIONS);
            requestPermissions(ask.toArray(new String[0]), PERMISSIONS);
            return;
        }
        store.enabled(true);
        ThermometerService.startIfEnabled(this);
        notifyPage();
    }
    @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        if (request != PERMISSIONS) return;
        if (ThermometerService.permitted(this)) setListening(true);
        else { toast("Basal needs the Nearby devices permission to find the thermometer."); notifyPage(); }
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == OPEN_FILE && chooser != null) { chooser.onReceiveValue(uri == null ? null : new Uri[]{uri}); chooser = null; }
        if (request == SAVE_FILE && pendingSave != null) {
            if (uri != null) try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                out.write(pendingSave.getBytes(StandardCharsets.UTF_8)); toast("Saved");
            } catch (IOException | RuntimeException e) { toast("Could not save the file"); }
            pendingSave = null;
        }
    }

    // ---- updates ----
    private String installedVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }
    private void check(boolean explicit) {
        if (busy) return;
        lastCheck = SystemClock.elapsedRealtime();
        UPDATES.execute(() -> {
            try {
                Updater.Release release = Updater.latest(installedVersion());
                runOnUiThread(() -> {
                    if (release != null) { available = release; banner.setText("Update available · v" + release.versionName + " — tap to update"); banner.setVisibility(View.VISIBLE); }
                    else if (explicit) toast("Basal v" + installedVersion() + " is up to date.");
                });
            } catch (Exception e) { if (explicit) runOnUiThread(() -> toast("Could not check for updates.")); }
        });
    }
    private void startUpdate() {
        Updater.Release release = available;
        if (release == null || busy) return;
        if (!getPackageManager().canRequestPackageInstalls()) {
            awaitingPermission = release;
            banner.setText("Allow “Install unknown apps” for Basal, then return here.");
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
        }
        busy = true;
        banner.setText("Downloading v" + release.versionName + "…");
        android.content.Context app = getApplicationContext();
        UPDATES.execute(() -> {
            try {
                File apk = Updater.download(app, release);
                runOnUiThread(() -> banner.setText("Installing… Basal will close and update."));
                Updater.install(app, apk);
            } catch (Exception e) { runOnUiThread(() -> banner.setText("Update failed · tap to retry v" + release.versionName)); }
            finally { busy = false; }
        });
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.basalBack ? window.basalBack() : false", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }
}
