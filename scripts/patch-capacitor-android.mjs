// Patch the Capacitor-generated android/ project for Al-Islaam Data.
// Run in CI after `cap add android` + `cap sync android`.
// No credentials here: signing comes from GitHub Actions secrets only.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const versionCode = process.env.VERSION_CODE || '1';
const versionName = process.env.VERSION_NAME || '1.0.0';
const hasSigning = Boolean(process.env.ANDROID_KEYSTORE_BASE64);

function edit(path, fn) {
  const full = join(root, path);
  if (!existsSync(full)) throw new Error(`Missing ${path}`);
  writeFileSync(full, fn(readFileSync(full, 'utf8')));
  console.log('patched', path);
}

// --- MainActivity: offline hardening (no white page) ---
const mainActivity = `package com.alislaam.data;

import android.content.Context;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.view.View;
import android.view.ViewGroup;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final String LIVE_URL = "https://alislaam.app/?forceHideBadge=true";
    private static final String OFFLINE_URL = "https://localhost/index.html";
    private boolean fallbackShown = false;
    private volatile boolean forceOffline = false;
    private boolean updateCheckDone = false;
    private Map<String, String[]> seedIndex = null;
    // Realtime connectivity (reference: Xirmo native Storefront.kt):
    // registerDefaultNetworkCallback + onAvailable/onLost/onCapabilitiesChanged.
    // WebView navigator.onLine + online/offline events are unreliable in
    // Capacitor (state sticks: online UI while offline and vice versa), so
    // Android is the source of truth and pushes every change into the page.
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private volatile Boolean lastOnline = null;
    private FrameLayout splashOverlay = null;
    private View platformSplashView = null;
    private Runnable removePlatformSplash = null;
    private TextView startupRecovery = null;
    private volatile boolean splashDismissed = false;
    private volatile boolean onlineAtStart = false;
    private boolean startupLoadStarted = false;
    private int startupDecision = 0;
    private int startupAttempt = 0;
    private final Handler startupHandler = new Handler(Looper.getMainLooper());
    private static final long STARTUP_RECOVERY_MS = 6500L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.parseColor("#008000")));
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#008000"));
        getWindow().setStatusBarColor(Color.parseColor("#008000"));
        getWindow().setNavigationBarColor(Color.parseColor("#008000"));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        WebView webView = bridge.getWebView();
        webView.setBackgroundColor(Color.parseColor("#008000"));
        // Android 12+ already presents a branded system splash. Keep that
        // actual view until the first intended WebView screen is ready.
        // Never add a second branded native overlay on these devices.
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            getSplashScreen().setOnExitAnimationListener(splash -> {
                if (splashDismissed || startupRecovery != null || isDestroyed()) {
                    splash.remove();
                } else {
                    platformSplashView = splash;
                    removePlatformSplash = splash::remove;
                }
            });
        } else {
            // Pre-Android 12 has no mandatory branded system splash.
            createLegacySplash();
        }

        // BridgeActivity may have scheduled the remote URL in super.onCreate.
        // Cancel that early request so every initial document goes through
        // the cache-first interceptor and receives the startup script.
        webView.stopLoading();
        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        // FAST OPEN: cache-first always (offline AND online). The cached /
        // bundled-seed home opens immediately with no network wait; a
        // background check then applies any update (see
        // backgroundUpdateCheck). Live data APIs are never cached.
        settings.setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // CACHE-FIRST (fast open): main frame + static assets are
                // served from the on-device cache / bundled seed immediately,
                // offline and online alike - no waiting for the network on
                // open. Anything not cached, and all live-data/API requests,
                // go to the network untouched. Updates are applied by the
                // background check after the home page is already open.
                try {
                    if (!"GET".equals(request.getMethod())) return null;
                    String url = request.getUrl().toString();
                    if (!url.startsWith("https://alislaam.app/")) return null;
                    if (url.equals("https://alislaam.app/__native_startup_logo.png")) {
                        return new WebResourceResponse("image/png", null,
                            getResources().openRawResource(R.drawable.startup_logo_bitmap));
                    }
                    if (!request.isForMainFrame() && !isStaticAsset(url)) return null;
                    WebResourceResponse cached = request.isForMainFrame() ? serveMainFrame(url) : serveOffline(url, false);
                    if (cached != null) return cached;
                } catch (Exception ignored) {}
                return null;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !fallbackShown) {
                    // Retry once from bundled/cached copy; never a white page
                    // and never an "Internet ma jiro" page.
                    fallbackShown = true;
                    forceOffline = true;
                    onlineAtStart = false;
                    view.loadUrl(LIVE_URL);
                }
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) { injectGreen(view); }
            public void onPageFinished(WebView view, String url) {
                injectGreen(view);
                if (lastOnline != null) pushConnectivityToPage(view,
                    splashDismissed ? lastOnline : onlineAtStart && lastOnline);
                // Cache refresh starts only after the first usable screen
                // has painted, not while the launch is still in progress.
                if (splashDismissed) refreshWhenScreenReady(view, 0);
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView().canGoBack()) {
                    bridge.getWebView().goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
        registerConnectivityCallback();
        beginStartup(webView);
    }

    // Do not classify a data-on/no-internet phone as online based on stale
    // Android validation. Offline starts instantly from the cache. When
    // Android reports Internet, allow the online web splash only after a
    // short, real reachability check to the app host. The deadline is hard.
    private void beginStartup(final WebView view) {
        final int decision = ++startupDecision;
        ++startupAttempt;
        startupHandler.removeCallbacksAndMessages(null);
        startupLoadStarted = false;
        onlineAtStart = false;
        if (!isValidatedOnline()) {
            startWithMode(view, decision, false);
            return;
        }
        startupHandler.postDelayed(() -> startWithMode(view, decision, false), 1200);
        new Thread(() -> {
            boolean reachable = false;
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(LIVE_URL).openConnection();
                connection.setRequestMethod("HEAD");
                connection.setConnectTimeout(750);
                connection.setReadTimeout(750);
                connection.setInstanceFollowRedirects(false);
                int code = connection.getResponseCode();
                reachable = code >= 200 && code < 400;
            } catch (Exception ignored) {
            } finally {
                if (connection != null) connection.disconnect();
            }
            final boolean online = reachable;
            runOnUiThread(() -> startWithMode(view, decision, online));
        }, "al-islaam-startup-check").start();
    }

    private void startWithMode(final WebView view, int decision, boolean online) {
        if (isDestroyed() || decision != startupDecision || startupLoadStarted) return;
        startupLoadStarted = true;
        onlineAtStart = online && isValidatedOnline();
        lastOnline = onlineAtStart;
        watchForFirstPaint(view);
        view.loadUrl(LIVE_URL);
    }

    // Real internet, not just data/wifi switched on: Android VALIDATED means
    // its own probe reached the internet (data ON + no internet = offline).
    private boolean isValidatedOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network network = cm.getActiveNetwork();
            if (network == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            return caps != null
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        } catch (Exception e) {
            return false;
        }
    }

    private void registerConnectivityCallback() {
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) { applyConnectivity(isValidatedOnline(), false); }
                @Override public void onLost(Network network) { applyConnectivity(isValidatedOnline(), false); }
                @Override public void onUnavailable() { applyConnectivity(false, false); }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    applyConnectivity(isValidatedOnline(), false);
                }
            };
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {}
    }

    private void applyConnectivity(final boolean online, final boolean force) {
        runOnUiThread(() -> {
            boolean changed = lastOnline == null || lastOnline != online;
            lastOnline = online;
            if (bridge == null || bridge.getWebView() == null) return;
            WebView webView = bridge.getWebView();
            webView.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
            if (!splashDismissed) {
                // Once startup becomes offline it must stay on the native
                // to Home path, even if connectivity flaps during opening.
                if (!online) onlineAtStart = false;
                if (startupLoadStarted) pushConnectivityToPage(webView, onlineAtStart && online);
                return;
            }
            if (online && (fallbackShown || forceOffline)) {
                fallbackShown = false;
                forceOffline = false;
                webView.loadUrl(LIVE_URL);
                return;
            }
            if (changed || force) pushConnectivityToPage(webView, online);
            if (online && splashDismissed) refreshWhenScreenReady(webView, 0);
        });
    }

    // Push the native truth into the web app in realtime: current live site
    // listens to window online/offline, newer builds also listen to
    // 'al-islaam-connectivity'. Dispatching the event flips the UI
    // (grey providers / Offline Mode highlight) immediately, no reload.
    private void pushConnectivityToPage(WebView view, boolean online) {
        String js = "(function(){var on=" + online + ";window.__AL_ISLAAM_ONLINE__=on;"
            + "try{sessionStorage.setItem('connectivity_status',on?'true':'false');}catch(e){}"
            + "try{window.dispatchEvent(new CustomEvent('al-islaam-connectivity',{detail:{online:on}}));}catch(e){}"
            + "try{window.dispatchEvent(new Event(on?'online':'offline'));}catch(e){}})()";
        view.evaluateJavascript(js, null);
    }

    @Override
    public void onDestroy() {
        startupHandler.removeCallbacksAndMessages(null);
        releasePlatformSplash();
        try {
            if (connectivityManager != null && networkCallback != null) {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            }
        } catch (Exception ignored) {}
        super.onDestroy();
    }


    // Only pre-Android 12, or the exceptional startup recovery screen.
    private void createLegacySplash() {
        if (splashOverlay != null) return;
        splashOverlay = new FrameLayout(this);
        splashOverlay.setBackgroundColor(Color.parseColor("#008000"));
        splashOverlay.setClickable(true);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.startup_logo);
        mark.setScaleType(ImageView.ScaleType.FIT_XY);
        mark.setContentDescription("Al-Islaam Data");
        FrameLayout.LayoutParams markParams = new FrameLayout.LayoutParams(
            dp(288), dp(288), Gravity.CENTER);
        splashOverlay.addView(mark, markParams);
        ((ViewGroup) findViewById(android.R.id.content)).addView(splashOverlay,
            new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void releasePlatformSplash() {
        Runnable remove = removePlatformSplash;
        removePlatformSplash = null;
        platformSplashView = null;
        if (remove != null) remove.run();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // Offline: wait for Home/registration/login. Online: hand off to the
    // matching website splash as soon as it paints, then let it open Home.
    // Returning users may render Login for one React frame while the saved
    // registration redirects to Home. Never reveal that intermediate frame.
    private String startupStateScript() {
        return "(function(){try{"
            + "var path=location.pathname;"
            + "var phone=localStorage.getItem('verifiedPhone')||'';"
            + "var registered=/^(61|77|62|68)[0-9]{7}$/.test(phone);"
            + "var visible=function(e){return !!(e&&e.getClientRects().length);};"
            + "var splash=document.querySelector('div.fixed.inset-0.z-50 > img.animate-pulse');"
            + "if(visible(splash))return 'websplash';"
            + "if(path==='/'&&registered)return 'pending';"
            + "if(path==='/providers')return (visible(document.querySelector('button[aria-label=\\\"Scheduled Orders\\\"]'))||visible(document.querySelector('div.fixed.bottom-0')))?'screen':'pending';"
            + "if(path==='/offline-mode')return visible(document.querySelector('input'))?'screen':'pending';"
            + "if(path==='/')return visible(document.querySelector('input#phone'))?'screen':'pending';"
            + "return visible(document.querySelector('header, h1, main, input, div.fixed.bottom-0'))?'screen':'pending';"
            + "}catch(e){return 'pending';}})()";
    }

    private void watchForFirstPaint(final WebView view) {
        final int attempt = ++startupAttempt;
        startupHandler.removeCallbacksAndMessages(null);
        final Runnable[] tick = new Runnable[1];
        final Runnable recovery = () -> {
            if (attempt == startupAttempt && !splashDismissed && !isDestroyed()) {
                showStartupRecovery(view);
            }
        };
        startupHandler.postDelayed(recovery, STARTUP_RECOVERY_MS);
        tick[0] = () -> {
            if (splashDismissed || isDestroyed() || attempt != startupAttempt) return;
            String js = startupStateScript();
            view.evaluateJavascript(js, value -> {
                if (splashDismissed || isDestroyed() || attempt != startupAttempt) return;
                boolean webSplash = value != null && value.contains("websplash");
                boolean screen = value != null && value.contains("screen");
                if (screen || (webSplash && onlineAtStart && isValidatedOnline())) {
                    // Confirm WebView's compositor has the real page before
                    // fading. This avoids a blank WebView frame on handoff.
                    view.postVisualStateCallback(attempt, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) {
                            if (attempt != startupAttempt || isDestroyed()) return;
                            if (webSplash && (!onlineAtStart || !isValidatedOnline())) {
                                startupHandler.postDelayed(tick[0], 60);
                                return;
                            }
                            dismissSplash(view);
                        }
                    });
                } else {
                    startupHandler.postDelayed(tick[0], 60);
                }
            });
        };
        startupHandler.post(tick[0]);
    }

    // Only shown on exceptional startup failure. No indefinite loading;
    // a user can retry while the normal readiness check continues.
    private void showStartupRecovery(final WebView view) {
        if (startupRecovery != null) return;
        // Exceptional failure only: expose a usable retry surface instead
        // of holding the system splash indefinitely.
        createLegacySplash();
        releasePlatformSplash();
        TextView retry = new TextView(this);
        retry.setText("App-ku weli ma furmin. Isku day mar kale");
        retry.setTextColor(Color.WHITE);
        retry.setTextSize(15);
        retry.setGravity(Gravity.CENTER);
        retry.setPadding(dp(16), dp(12), dp(16), dp(12));
        retry.setBackgroundColor(Color.parseColor("#006600"));
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        params.bottomMargin = dp(64);
        startupRecovery = retry;
        splashOverlay.addView(retry, params);
        retry.setOnClickListener(v -> {
            splashOverlay.removeView(retry);
            startupRecovery = null;
            fallbackShown = false;
            forceOffline = false;
            view.stopLoading();
            beginStartup(view);
        });
    }

    private void dismissSplash(final WebView view) {
        if (splashDismissed) return;
        splashDismissed = true;
        startupHandler.removeCallbacksAndMessages(null);
        FrameLayout overlay = splashOverlay;
        View platform = platformSplashView;
        if (platform != null) {
            // Fade the actual Android system splash, directly into the
            // prepared Home (offline) or styled web splash (online).
            platform.animate().alpha(0f).setDuration(160).withEndAction(() -> {
                releasePlatformSplash();
                refreshWhenScreenReady(view, 0);
            }).start();
        } else if (overlay != null) {
            view.postOnAnimation(() -> overlay.animate()
                .alpha(0f).setDuration(160).withEndAction(() -> {
                    if (overlay.getParent() != null) {
                        ((ViewGroup) overlay.getParent()).removeView(overlay);
                    }
                    splashOverlay = null;
                    startupRecovery = null;
                    refreshWhenScreenReady(view, 0);
                }).start());
        } else {
            // A warm recreation may not have a starting-window view.
            // The exit listener removes it immediately if it arrives late.
            refreshWhenScreenReady(view, 0);
        }
    }

    private void refreshWhenScreenReady(final WebView view, final int checks) {
        if (isDestroyed() || checks >= 48 || updateCheckDone) return;
        view.evaluateJavascript(startupStateScript(), value -> {
            if (isDestroyed()) return;
            if (value != null && value.contains("screen")) maybeRefreshInBackground(view);
            else startupHandler.postDelayed(() -> refreshWhenScreenReady(view, checks + 1), 250);
        });
    }

    private void maybeRefreshInBackground(WebView view) {
        if (!isValidatedOnline() || forceOffline || updateCheckDone) return;
        String url = view.getUrl();
        if (url == null || !url.startsWith("https://alislaam.app/")) return;
        updateCheckDone = true;
        backgroundUpdateCheck(view);
    }

    // Inject native connectivity and consistent artwork. Offline opens
    // directly; online retains the actual website splash. The site's
    // saved-phone and protected-route checks remain unchanged. Do not
    // monkey-patch global setTimeout or unrelated app timers.
    private WebResourceResponse serveMainFrame(String url) {
        try {
            byte[] bytes = null;
            File cached = new File(new File(getFilesDir(), "offline-cache"), cacheKey(url));
            if (cached.exists() && cached.length() > 0) {
                bytes = java.nio.file.Files.readAllBytes(cached.toPath());
            } else {
                String[] seed = seedIndex().get(url);
                if (seed == null) seed = seedIndex().get(LIVE_URL);
                if (seed != null) {
                    InputStream in = getAssets().open("offline-seed/" + seed[0]);
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    in.close();
                    bytes = out.toByteArray();
                }
            }
            if (bytes == null) return null;
            String html = new String(bytes, StandardCharsets.UTF_8);
            boolean online = (splashDismissed || onlineAtStart) && isValidatedOnline() && !forceOffline;
            String css = "html,body{background:#008000}"
                + "div.fixed.inset-0.z-50:has(>img.animate-pulse){background:#008000!important}"
                + "div.fixed.inset-0.z-50>img.animate-pulse{position:absolute!important;top:50%;left:50%;transform:translate(-50%,-50%);width:200px!important;height:200px!important;animation:none!important;border-radius:0!important;content:url(https://alislaam.app/__native_startup_logo.png)}"
                // Replace the web splash spinner with a slim, white loading
                // bar. Startup has no numeric progress API, so the moving
                // segment indicates activity without inventing a percentage.
                + "div.fixed.inset-0.z-50:has(>img.animate-pulse)>div.animate-spin{position:absolute;top:calc(50% + 112px);left:50%;transform:translateX(-50%)!important;margin:0!important;width:156px!important;height:4px!important;max-width:55%;border:0!important;border-radius:999px!important;background:rgba(255,255,255,.28)!important;overflow:hidden;animation:none!important}"
                + "div.fixed.inset-0.z-50:has(>img.animate-pulse)>div.animate-spin::before{content:'';display:block;width:42%;height:100%;background:#fff;border-radius:inherit;animation:alIslaamStartupProgress 1.2s ease-in-out infinite}"
                + "@keyframes alIslaamStartupProgress{0%{transform:translateX(-100%)}100%{transform:translateX(240%)}}"
                + "@media(prefers-reduced-motion:reduce){div.fixed.inset-0.z-50:has(>img.animate-pulse)>div.animate-spin::before{animation:none;transform:translateX(70%)}}";
            if (!splashDismissed && (!onlineAtStart || !online)) {
                // Defense in depth for older cached website bundles: even
                // if their startup flag is ignored, their splash is never
                // visible on an offline launch.
                css += "div.fixed.inset-0.z-50:has(>img.animate-pulse){visibility:hidden!important;pointer-events:none!important}";
            }
            String inject = "<link rel='preload' as='image' href='https://alislaam.app/__native_startup_logo.png'><style>" + css + "</style><script>"
                + "window.__AL_ISLAAM_ONLINE__=" + online + ";"
                + "try{sessionStorage.setItem('connectivity_status','" + online + "');}catch(e){}";
            if (!splashDismissed && (!onlineAtStart || !online)) {
                // Offline launch skips the web splash, without bypassing auth.
                inject += "try{sessionStorage.setItem('appInitialized','true');}catch(e){}";
            } else if (!splashDismissed) {
                // Online cold start deliberately keeps the site's real splash.
                inject += "try{sessionStorage.removeItem('appInitialized');}catch(e){}";
            }
            inject += "</script>";
            int headEnd = html.indexOf(">", html.toLowerCase().indexOf("<head"));
            if (headEnd > 0) html = html.substring(0, headEnd + 1) + inject + html.substring(headEnd + 1);
            else html = inject + html;
            return new WebResourceResponse("text/html", "UTF-8",
                new java.io.ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ignored) {}
        return null;
    }

    private boolean isStaticAsset(String url) {
        String u = url.split("\\\\?")[0].toLowerCase();
        return u.contains("/assets/")
            || u.endsWith(".js") || u.endsWith(".mjs") || u.endsWith(".css")
            || u.endsWith(".png") || u.endsWith(".jpg") || u.endsWith(".jpeg")
            || u.endsWith(".webp") || u.endsWith(".svg") || u.endsWith(".ico")
            || u.endsWith(".woff2") || u.endsWith(".woff") || u.endsWith(".mp3");
    }

    // Asset filenames (/assets/index-AbC123.js) identify the site version.
    // Raw HTML cannot be compared: it carries a fresh timestamp per fetch.
    private java.util.Set<String> assetNames(String html) {
        java.util.Set<String> out = new java.util.HashSet<>();
        if (html == null) return out;
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("/assets/[A-Za-z0-9._-]+").matcher(html);
        while (m.find()) out.add(m.group());
        return out;
    }

    private String readCachedHomeHtml() {
        try {
            File cached = new File(new File(getFilesDir(), "offline-cache"), cacheKey(LIVE_URL));
            if (cached.exists() && cached.length() > 0) {
                return new String(java.nio.file.Files.readAllBytes(cached.toPath()), StandardCharsets.UTF_8);
            }
            String[] seed = seedIndex().get(LIVE_URL);
            if (seed != null) {
                InputStream in = getAssets().open("offline-seed/" + seed[0]);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                in.close();
                return out.toString("UTF-8");
            }
        } catch (Exception ignored) {}
        return null;
    }

    // Background update check AFTER the cached home is already open.
    // Prepare new assets and then atomically publish the HTML for the
    // next natural app launch; never reload the visible page during use.
    private void backgroundUpdateCheck(final WebView view) {
        new Thread(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(LIVE_URL).openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) AlIslaamData");
                if (conn.getResponseCode() != 200) { conn.disconnect(); return; }
                InputStream in = conn.getInputStream();
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                in.close();
                conn.disconnect();
                String freshHtml = out.toString("UTF-8");
                java.util.Set<String> freshAssets = assetNames(freshHtml);
                File dir = new File(getFilesDir(), "offline-cache");
                if (!dir.exists()) dir.mkdirs();
                boolean ready = !freshAssets.isEmpty();
                for (String asset : freshAssets) {
                    String assetUrl = "https://alislaam.app" + asset;
                    File dest = new File(dir, cacheKey(assetUrl));
                    downloadToCache(assetUrl, dest, true);
                    ready &= dest.exists() && dest.length() > 0;
                }
                if (ready) {
                    File next = new File(dir, cacheKey(LIVE_URL) + ".next");
                    try (FileOutputStream fos = new FileOutputStream(next)) {
                        fos.write(out.toByteArray());
                    }
                    if (!next.renameTo(new File(dir, cacheKey(LIVE_URL)))) next.delete();
                }
                runOnUiThread(() -> {
                    if (!isDestroyed()) refreshOfflineCache(view);
                });
            } catch (Exception ignored) {}
        }).start();
    }

    private String cacheKey(String url) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(url.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) { return String.valueOf(url.hashCode()); }
    }

    private String mimeFor(String url, String fallback) {
        String u = url.split("\\\\?")[0].toLowerCase();
        if (u.endsWith(".js") || u.endsWith(".mjs")) return "application/javascript";
        if (u.endsWith(".css")) return "text/css";
        if (u.endsWith(".html") || u.endsWith("/")) return "text/html";
        if (u.endsWith(".json")) return "application/json";
        if (u.endsWith(".png")) return "image/png";
        if (u.endsWith(".jpg") || u.endsWith(".jpeg")) return "image/jpeg";
        if (u.endsWith(".webp")) return "image/webp";
        if (u.endsWith(".svg")) return "image/svg+xml";
        if (u.endsWith(".ico")) return "image/x-icon";
        if (u.endsWith(".woff2")) return "font/woff2";
        if (u.endsWith(".woff")) return "font/woff";
        if (u.endsWith(".mp3")) return "audio/mpeg";
        return fallback != null ? fallback : "application/octet-stream";
    }

    private synchronized Map<String, String[]> seedIndex() {
        if (seedIndex != null) return seedIndex;
        seedIndex = new HashMap<>();
        try {
            InputStream in = getAssets().open("offline-seed/index.json");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            in.close();
            JSONObject root = new JSONObject(out.toString("UTF-8"));
            JSONArray names = root.names();
            if (names != null) {
                for (int i = 0; i < names.length(); i++) {
                    String url = names.getString(i);
                    JSONObject e = root.getJSONObject(url);
                    seedIndex.put(url, new String[]{e.getString("f"), e.optString("t", null)});
                }
            }
        } catch (Exception ignored) {}
        return seedIndex;
    }

    private WebResourceResponse serveOffline(String url, boolean mainFrame) {
        try {
            // 1) refreshed on-device cache, 2) bundled seed from build time
            File cached = new File(new File(getFilesDir(), "offline-cache"), cacheKey(url));
            if (cached.exists() && cached.length() > 0) {
                return new WebResourceResponse(mimeFor(url, null), "UTF-8", new FileInputStream(cached));
            }
            String[] seed = seedIndex().get(url);
            if (seed == null && mainFrame) seed = seedIndex().get(LIVE_URL);
            if (seed != null) {
                InputStream in = getAssets().open("offline-seed/" + seed[0]);
                return new WebResourceResponse(mimeFor(url, seed[1]), "UTF-8", in);
            }
            if (mainFrame) {
                File home = new File(new File(getFilesDir(), "offline-cache"), cacheKey(LIVE_URL));
                if (home.exists() && home.length() > 0) {
                    return new WebResourceResponse("text/html", "UTF-8", new FileInputStream(home));
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    // After an online load, refresh the on-device offline copy (HTML + the
    // assets the page actually used), so the next offline open is current.
    private void refreshOfflineCache(final WebView view) {
        String js = "(function(){try{var u=[location.href];"
            + "performance.getEntriesByType('resource').forEach(function(r){u.push(r.name);});"
            + "return JSON.stringify(u);}catch(e){return '[]';}})()";
        view.evaluateJavascript(js, value -> {
            new Thread(() -> {
                try {
                    String json = new JSONArray("[" + value + "]").getString(0);
                    JSONArray urls = new JSONArray(json);
                    File dir = new File(getFilesDir(), "offline-cache");
                    if (!dir.exists()) dir.mkdirs();
                    for (int i = 0; i < urls.length(); i++) {
                        String url = urls.getString(i);
                        if (!url.startsWith("https://alislaam.app/")) continue;
                        if (!isStaticAsset(url)) continue;
                        downloadToCache(url, new File(dir, cacheKey(url)), true);
                    }
                } catch (Exception ignored) {}
            }).start();
        });
    }

    private void downloadToCache(String url, File dest, boolean skipExisting) {
        if (skipExisting && dest.exists() && dest.length() > 0) return;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) AlIslaamData");
            if (conn.getResponseCode() != 200) return;
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n; long total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > 8 * 1024 * 1024) { in.close(); return; }
                out.write(buf, 0, n);
            }
            in.close();
            if (out.size() == 0) return;
            FileOutputStream fos = new FileOutputStream(dest);
            fos.write(out.toByteArray());
            fos.close();
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void injectGreen(WebView view) {
        String css = "header{background:#008000!important;color:#fff!important}header *{color:#fff!important}div.fixed.bottom-0>div{background:#008000!important;border-color:#008000!important}div.fixed.bottom-0 *{color:#fff!important;stroke:#fff!important}";
        String js = "(function(){var id='al-islaam-green';if(document.getElementById(id))return;var st=document.createElement('style');st.id=id;st.textContent='" + css + "';(document.head||document.documentElement).appendChild(st);var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content','#008000');})()";
        view.evaluateJavascript(js, null);
    }
}
`;
const javaDir = join(root, 'android/app/src/main/java/com/alislaam/data');
mkdirSync(javaDir, { recursive: true });
writeFileSync(join(javaDir, 'MainActivity.java'), mainActivity);
console.log('wrote MainActivity.java');

// --- AndroidManifest: no cleartext ---
edit('android/app/src/main/AndroidManifest.xml', (s) =>
  s.replace('android:usesCleartextTraffic="true"', 'android:usesCleartextTraffic="false"'));

// --- strings.xml: app name ---
edit('android/app/src/main/res/values/strings.xml', (s) =>
  s
    .replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">Al-Islaam Data</string>')
    .replace(/<string name="title_activity_main">[^<]*<\/string>/, '<string name="title_activity_main">Al-Islaam Data</string>'));

// --- variables.gradle: target/compile SDK 36 (Play requirement) ---
edit('android/variables.gradle', (s) =>
  s
    .replace(/compileSdkVersion = \d+/, 'compileSdkVersion = 36')
    .replace(/targetSdkVersion = \d+/, 'targetSdkVersion = 36'));

// --- app/build.gradle: version + signing from secrets (never in repo) ---
edit('android/app/build.gradle', (s) => {
  let out = s
    .replace(/versionCode \d+/, `versionCode ${versionCode}`)
    .replace(/versionName "[^"]*"/, `versionName "${versionName}"`);
  if (hasSigning && !out.includes('signingConfigs')) {
    out = out.replace(
      /buildTypes\s*\{/,
      `signingConfigs {
        release {
            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("ANDROID_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
        }`
    );
  }
  return out;
});

console.log(hasSigning
  ? 'Signing: release keystore from Actions secrets'
  : 'Signing: NO secrets set - release build will be unsigned/debug fallback in workflow');

// --- Logo icon 512 + green native splash + green status/header + lighten ---
import { readFileSync as rf, writeFileSync as wf, existsSync as ex, mkdirSync as mk } from 'node:fs';
function decodeAsset(name, dest) {
  const b64 = rf(join(root, 'assets', name + '.b64'), 'utf8');
  mk(join(root, dest, '..'), { recursive: true });
  wf(join(root, dest), Buffer.from(b64, 'base64'));
  console.log('wrote', dest);
}
// New Al-Islaam logo (512x512) replaces old icon before CI icon generation
decodeAsset('icon-512.png', 'public/icon-512.png');
// Green native splash (white logo on #008000) for all densities
// Lighten: ONE optimized splash (720x1280 palette PNG ~10KB) instead of
// 11 copies of a 65KB PNG (~720KB). Android scales it per density.
decodeAsset('splash.png', 'android/app/src/main/res/drawable/splash.png');
// The existing supplied logo is used unchanged. XML padding keeps the
// complete wordmark in Android 12's mask-safe zone, and the native overlay
// uses the identical drawable at 288dp, without resizing between stages.
decodeAsset('icon-512.png', 'android/app/src/main/res/drawable-nodpi/startup_logo_bitmap.png');
wf(join(root, 'android/app/src/main/res/drawable/startup_logo.xml'), `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:left="44dp" android:right="44dp" android:top="44dp" android:bottom="44dp">
        <bitmap android:src="@drawable/startup_logo_bitmap" android:gravity="fill" />
    </item>
</layer-list>
`);
import { rmSync } from 'node:fs';
for (const d of ['drawable-port-mdpi', 'drawable-port-hdpi', 'drawable-port-xhdpi', 'drawable-port-xxhdpi', 'drawable-port-xxxhdpi', 'drawable-land-mdpi', 'drawable-land-hdpi', 'drawable-land-xhdpi', 'drawable-land-xxhdpi', 'drawable-land-xxxhdpi']) {
  rmSync(join(root, `android/app/src/main/res/${d}/splash.png`), { force: true });
}
// Green everywhere: ALL themes (incl. launch + night + Android 12 splash)
// Matching green native and web splash for online; offline skips web splash.
import { readdirSync } from 'node:fs';
const resDir = join(root, 'android/app/src/main/res');
for (const d of readdirSync(resDir)) {
  if (d.startsWith('drawable') && d !== 'drawable') rmSync(join(resDir, d, 'splash.png'), { force: true });
  if (!d.startsWith('values')) continue;
  for (const fn of ['styles.xml','themes.xml']) {
    const f = join(resDir, d, fn);
    if (!ex(f)) continue;
    let t = rf(f, 'utf8');
    t = t.replace(/<item name="(android:)?(statusBarColor|navigationBarColor|windowBackground|windowSplashScreenBackground|postSplashScreenTheme)">[^<]*<\/item>/g, '');
    const items = '<item name="android:statusBarColor">#008000</item><item name="android:navigationBarColor">#008000</item><item name="android:windowBackground">#008000</item><item name="android:windowLightStatusBar">false</item><item name="android:windowLightNavigationBar">false</item>';
    t = t.replace(/(<style name="AppTheme[^"]*"[^>]*>)/g, '$1' + items);
    wf(f, t); console.log('green theme', d, fn);
  }
}
// Android 12+ system splash: same artwork and green as the native overlay
mk(join(resDir, 'values-v31'), { recursive: true });
wf(join(resDir, 'values-v31/styles.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBarLaunch" parent="AppTheme.NoActionBar">
        <item name="android:windowBackground">#008000</item>
        <item name="android:statusBarColor">#008000</item>
        <item name="android:navigationBarColor">#008000</item>
        <item name="android:windowSplashScreenBackground">#008000</item>
        <item name="android:windowSplashScreenAnimatedIcon">@drawable/startup_logo</item>
        <item name="android:windowSplashScreenAnimationDuration">0</item>
    </style>
</resources>
`);
console.log('values-v31 green splash written');
// The Activity owns splash presentation. Remove Capacitor's separate
// splash plugin (and the unused keyboard plugin) from the generated project
// so it cannot install its own exit listener or show another native view.
for (const f of ['android/capacitor.settings.gradle', 'android/app/build.gradle', 'android/app/capacitor.build.gradle']) {
  if (!ex(join(root, f))) continue;
  let s = rf(join(root, f), 'utf8');
  const out = s.split('\n').filter((l) => !l.includes('capacitor-keyboard') && !l.includes('capacitor-splash-screen')).join('\n');
  if (out !== s) { wf(join(root, f), out); console.log('removed redundant native plugins from', f); }
}
{
  const plugins = join(root, 'android/app/src/main/assets/capacitor.plugins.json');
  if (ex(plugins)) {
    const entries = JSON.parse(rf(plugins, 'utf8'));
    if (Array.isArray(entries)) {
      const keep = entries.filter((p) => !/splashscreen|splash-screen|capacitor-keyboard/i.test(JSON.stringify(p)));
      wf(plugins, JSON.stringify(keep, null, 2));
    }
  }
}
// Lighten 100% (function unchanged):
// Root cause of the 4.8MB APK: without signing secrets the workflow builds
// assembleDebug, so release-only R8 never ran and classes.dex stayed 3.4MB.
// Force R8 + resource shrinking on BOTH build types, strip unused locales,
// and quantize launcher icons at build time (after CI generates them).
edit('android/app/build.gradle', (s2) => {
  let out = s2;
  if (!out.includes('resConfigs')) {
    out = out.replace(/(versionName "[^"]*")/, '$1\n        resConfigs "en"');
  }
  if (!out.includes('AL-ISLAAM LIGHTEN')) {
    out += `
// AL-ISLAAM LIGHTEN (appended by patch script; later DSL wins)
android {
    buildTypes {
        debug {
            minifyEnabled true
            shrinkResources true
            debuggable false
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        }
        release {
            minifyEnabled true
            shrinkResources true
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        }
    }
    packagingOptions {
        resources {
            excludes += ['META-INF/*.version', 'DebugProbesKt.bin', 'META-INF/DEPENDENCIES', 'META-INF/LICENSE*', 'META-INF/NOTICE*']
        }
    }
    lint {
        checkReleaseBuilds false
    }
}
tasks.matching { it.name == 'preBuild' }.configureEach {
    doFirst {
        exec { commandLine 'python3', "\${rootDir}/optimize-images.py" }
    }
}
`;
  }
  return out;
});
// ProGuard keeps: Capacitor discovers plugins by class name (reflection),
// so keep Capacitor + app classes; everything else is R8-shrunk/obfuscated.
{
  const pg = join(root, 'android/app/proguard-rules.pro');
  const rules = ex(pg) ? rf(pg, 'utf8') : '';
  if (!rules.includes('AL-ISLAAM KEEPS')) {
    wf(pg, rules + `
# AL-ISLAAM KEEPS
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class com.alislaam.data.** { *; }
-keepattributes Signature,InnerClasses,EnclosingMethod
-dontwarn org.apache.cordova.**
-allowaccessmodification
`);
    console.log('proguard keeps written');
  }
}
// Build-time icon optimizer (runs in preBuild, after CI icon generation):
// palette-quantize every mipmap PNG; launcher icons have few colours.
wf(join(root, 'android/optimize-images.py'), `
import os
try:
    from PIL import Image
except ImportError:
    raise SystemExit(0)
here = os.path.dirname(os.path.abspath(__file__))
base = os.path.join(here, 'app/src/main/res')
# Icon FIT (no crop): the full logo (incl. AL-ISLAAM text) sits inside the
# adaptive-icon safe zone. Foreground = logo at 66% centred on green;
# legacy/round = logo at 80% centred on green. Nothing is cut off by the
# circle/squircle mask.
src_path = os.path.join(here, '..', 'public', 'icon-512.png')
GREEN = (0, 128, 0, 255)
def fitted(size, ratio):
    canvas = Image.new('RGBA', (size, size), GREEN)
    inner = max(1, int(size * ratio))
    logo = Image.open(src_path).convert('RGBA').resize((inner, inner), Image.LANCZOS)
    canvas.alpha_composite(logo, ((size - inner) // 2, (size - inner) // 2))
    return canvas
densities = {'mdpi': (48, 108), 'hdpi': (72, 162), 'xhdpi': (96, 216), 'xxhdpi': (144, 324), 'xxxhdpi': (192, 432)}
for density, (icon, foreground) in densities.items():
    folder = os.path.join(base, 'mipmap-' + density)
    os.makedirs(folder, exist_ok=True)
    fitted(icon, 0.80).save(os.path.join(folder, 'ic_launcher.png'))
    fitted(icon, 0.80).save(os.path.join(folder, 'ic_launcher_round.png'))
    fitted(foreground, 0.66).save(os.path.join(folder, 'ic_launcher_foreground.png'))
bg = os.path.join(base, 'values', 'ic_launcher_background.xml')
if os.path.exists(bg):
    t = open(bg).read().replace('#FFFFFF', '#008000').replace('#ffffff', '#008000').replace('#006f00', '#008000')
    open(bg, 'w').write(t)
for d in os.listdir(base):
    if not d.startswith('mipmap'):
        continue
    folder = os.path.join(base, d)
    for f in os.listdir(folder):
        if not f.endswith('.png'):
            continue
        p = os.path.join(folder, f)
        im = Image.open(p).convert('RGBA')
        q = im.quantize(colors=256, method=Image.FASTOCTREE)
        q.save(p, 'PNG', optimize=True)
print('icons fitted + quantized')
`);
console.log('optimize-images.py written');

// --- Firebase FCM notifications + Al-Islaam notification icon ---
// google-services.json: NEVER invented here. Checked existing files are for
// other packages (com.iftin.internet / com.iftin.* resellers), NOT
// com.alislaam.data, so they are deliberately NOT used. When Saabir provides
// the correct file, put it at repo root google-services.json (or set
// GOOGLE_SERVICES_JSON_BASE64 secret + pass it in the workflow env); this
// script validates the package and copies it to android/app/. Until then the
// app builds and runs normally, FCM token fetch is guarded and just logs.
{
  const dest = join(root, 'android/app/google-services.json');
  let raw = null;
  if (process.env.GOOGLE_SERVICES_JSON_BASE64) {
    raw = Buffer.from(process.env.GOOGLE_SERVICES_JSON_BASE64, 'base64').toString('utf8');
  } else if (ex(join(root, 'google-services.json'))) {
    raw = rf(join(root, 'google-services.json'), 'utf8');
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const pkgs = (parsed.client || []).map(
        (c) => c.client_info && c.client_info.android_client_info && c.client_info.android_client_info.package_name
      );
      if (pkgs.includes('com.alislaam.data')) {
        wf(dest, raw);
        console.log('google-services.json copied (package com.alislaam.data verified)');
      } else {
        console.log('WARNING google-services.json package mismatch, NOT copied:', pkgs.join(','));
      }
    } catch (e) {
      console.log('WARNING google-services.json invalid JSON, NOT copied');
    }
  } else {
    console.log('WARNING no google-services.json for com.alislaam.data yet - FCM wired but inactive until provided');
  }
}
// Notification status-bar icon: white Al-Islaam logo silhouette (all densities)
for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
  decodeAsset('ic_stat_al_islaam-' + d + '.png', 'android/app/src/main/res/drawable-' + d + '/ic_stat_al_islaam.png');
}
// Notification accent colour resource
{
  const colorsPath = join(resDir, 'values/colors.xml');
  let colors = ex(colorsPath) ? rf(colorsPath, 'utf8') : '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n';
  if (!colors.includes('al_islaam_notification_color')) {
    colors = colors.replace('</resources>', '    <color name="al_islaam_notification_color">#008000</color>\n</resources>');
    wf(colorsPath, colors);
  }
  console.log('notification colour written');
}
// FirebaseMessagingService: shows notification with Al-Islaam logo icon
const messagingService = [
  'package com.alislaam.data;',
  '',
  'import android.app.NotificationChannel;',
  'import android.app.NotificationManager;',
  'import android.app.PendingIntent;',
  'import android.content.Context;',
  'import android.content.Intent;',
  'import android.content.SharedPreferences;',
  'import android.graphics.BitmapFactory;',
  'import android.os.Build;',
  'import androidx.core.app.NotificationCompat;',
  'import com.google.firebase.messaging.FirebaseMessagingService;',
  'import com.google.firebase.messaging.RemoteMessage;',
  'import java.util.Map;',
  '',
  'public class AlIslaamMessagingService extends FirebaseMessagingService {',
  '    public static final String CHANNEL_ID = "al_islaam_default";',
  '',
  '    public static void ensureChannel(Context ctx) {',
  '        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {',
  '            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);',
  '            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {',
  '                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Al-Islaam Data", NotificationManager.IMPORTANCE_HIGH);',
  '                ch.setDescription("Al-Islaam Data notifications");',
  '                nm.createNotificationChannel(ch);',
  '            }',
  '        }',
  '    }',
  '',
  '    @Override',
  '    public void onNewToken(String token) {',
  '        SharedPreferences prefs = getSharedPreferences("al_islaam_push", MODE_PRIVATE);',
  '        prefs.edit().putString("fcm_token", token).apply();',
  '    }',
  '',
  '    @Override',
  '    public void onMessageReceived(RemoteMessage message) {',
  '        ensureChannel(this);',
  '        String title = "Al-Islaam Data";',
  '        String body = "";',
  '        String url = null;',
  '        if (message.getNotification() != null) {',
  '            if (message.getNotification().getTitle() != null) title = message.getNotification().getTitle();',
  '            if (message.getNotification().getBody() != null) body = message.getNotification().getBody();',
  '        }',
  '        Map<String, String> data = message.getData();',
  '        if (data != null) {',
  '            if (data.containsKey("title")) title = data.get("title");',
  '            if (data.containsKey("body")) body = data.get("body");',
  '            if (data.containsKey("url")) url = data.get("url");',
  '        }',
  '        Intent intent = new Intent(this, MainActivity.class);',
  '        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);',
  '        if (url != null) intent.putExtra("al_islaam_url", url);',
  '        PendingIntent pending = PendingIntent.getActivity(this, 0, intent,',
  '            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);',
  '        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)',
  '            .setSmallIcon(R.drawable.ic_stat_al_islaam)',
  '            .setLargeIcon(BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher))',
  '            .setColor(0xFF008000)',
  '            .setContentTitle(title)',
  '            .setContentText(body)',
  '            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))',
  '            .setPriority(NotificationCompat.PRIORITY_HIGH)',
  '            .setAutoCancel(true)',
  '            .setContentIntent(pending);',
  '        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);',
  '        if (nm != null) nm.notify((int) System.currentTimeMillis(), builder.build());',
  '    }',
  '}',
  ''
].join('\n');
wf(join(javaDir, 'AlIslaamMessagingService.java'), messagingService);
console.log('wrote AlIslaamMessagingService.java');
// MainActivity: notification permission (Android 13+) + FCM token (guarded,
// no crash without google-services.json) + token exposed to the web app
edit('android/app/src/main/java/com/alislaam/data/MainActivity.java', (s) => {
  let out = s;
  out = out.replace(
    'import android.os.Bundle;',
    'import android.Manifest;\nimport android.content.pm.PackageManager;\nimport android.os.Build;\nimport android.os.Bundle;\nimport android.util.Log;'
  );
  out = out.replace(
    'getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);',
    'getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);\n        AlIslaamMessagingService.ensureChannel(this);\n        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {\n            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1001);\n        }\n        try {\n            com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken()\n                .addOnCompleteListener(task -> {\n                    if (task.isSuccessful() && task.getResult() != null) {\n                        getSharedPreferences("al_islaam_push", MODE_PRIVATE).edit().putString("fcm_token", task.getResult()).apply();\n                        Log.i("AlIslaamPush", "FCM token ready");\n                    } else {\n                        Log.w("AlIslaamPush", "FCM token unavailable (google-services.json for com.alislaam.data needed)");\n                    }\n                });\n        } catch (Exception e) {\n            Log.w("AlIslaamPush", "Firebase not configured yet: " + e.getMessage());\n        }'
  );
  // Expose token to web app (localStorage + window var) on every page load
  out = out.replace(
    'private void injectGreen(WebView view) {',
    'private void injectGreen(WebView view) {\n        try {\n            String token = getSharedPreferences("al_islaam_push", MODE_PRIVATE).getString("fcm_token", null);\n            if (token != null) {\n                view.evaluateJavascript("(function(){try{localStorage.setItem(\'al_islaam_fcm_token\',\'" + token + "\');window.__AL_ISLAAM_FCM_TOKEN__=\'" + token + "\';}catch(e){}})()", null);\n            }\n        } catch (Exception ignored) {}'
  );
  return out;
});
// AndroidManifest: permission + FCM service + default icon/colour/channel
edit('android/app/src/main/AndroidManifest.xml', (s) => {
  let out = s;
  if (!out.includes('POST_NOTIFICATIONS')) {
    out = out.replace('<application', '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n    <application');
  }
  if (!out.includes('ACCESS_NETWORK_STATE')) {
    out = out.replace('<application', '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />\n    <application');
  }
  if (!out.includes('AlIslaamMessagingService')) {
    const svc = '        <service android:name=".AlIslaamMessagingService" android:exported="false">\n'
      + '            <intent-filter>\n'
      + '                <action android:name="com.google.firebase.MESSAGING_EVENT" />\n'
      + '            </intent-filter>\n'
      + '        </service>\n'
      + '        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_al_islaam" />\n'
      + '        <meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/al_islaam_notification_color" />\n'
      + '        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="al_islaam_default" />\n';
    out = out.replace('</application>', svc + '    </application>');
  }
  return out;
});
// Gradle: Firebase Messaging dependency (Capacitor template already applies
// google-services plugin conditionally when android/app/google-services.json
// exists). No push plugin needed - native service above is lighter.
edit('android/app/build.gradle', (s) => {
  if (s.includes('firebase-messaging')) return s;
  return s + "\n// AL-ISLAAM FCM\ndependencies {\n    implementation platform('com.google.firebase:firebase-bom:33.7.0')\n    implementation 'com.google.firebase:firebase-messaging'\n}\n";
});
// ProGuard keeps for Firebase
{
  const pg = join(root, 'android/app/proguard-rules.pro');
  const rules = ex(pg) ? rf(pg, 'utf8') : '';
  if (!rules.includes('AL-ISLAAM FCM KEEPS')) {
    wf(pg, rules + '\n# AL-ISLAAM FCM KEEPS\n-keep class com.google.firebase.** { *; }\n-keep class com.google.android.gms.** { *; }\n-dontwarn com.google.firebase.**\n-dontwarn com.google.android.gms.**\n');
    console.log('firebase proguard keeps written');
  }
}
console.log('FCM notifications wired (icon=Al-Islaam logo, channel=al_islaam_default)');

// --- Full offline seed: snapshot the live site into the APK at build time ---
// First install offline opens the real home page (not "Internet ma jiro").
// MainActivity serves these files when offline and refreshes an on-device
// copy after every online load, so the seed is only the starting point.
{
  const { createHash } = await import('node:crypto');
  const seedDir = join(root, 'android/app/src/main/assets/offline-seed');
  mk(seedDir, { recursive: true });
  const index = {};
  const LIVE = 'https://alislaam.app/?forceHideBadge=true';
  async function grab(url) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android) AlIslaamData' } });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > 8 * 1024 * 1024) return null;
      const name = createHash('sha256').update(url).digest('hex');
      wf(join(seedDir, name), buf);
      index[url] = { f: name, t: (res.headers.get('content-type') || '').split(';')[0] || null };
      return buf.toString('utf8');
    } catch (e) { console.log('seed skip', url, e.message); return null; }
  }
  const html = await grab(LIVE);
  if (html) {
    const urls = new Set();
    for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
      try {
        const u = new URL(m[1], 'https://alislaam.app/');
        if (u.origin === 'https://alislaam.app' && !/\.(mp3|mp4)$/i.test(u.pathname)) urls.add(u.toString());
      } catch {}
    }
    for (const u of urls) await grab(u);
    // Images referenced only from JS (e.g. splash/home logo) are not in the
    // HTML; scan cached JS text for /images/... paths so offline home is
    // complete, and always seed the logo.
    await grab('https://alislaam.app/images/al-islaam-logo.png');
    try {
      const { readFileSync: rfs } = await import('node:fs');
      const extra = new Set();
      for (const [u, e] of Object.entries(index)) {
        if (!/\.js(\?|$)/.test(u)) continue;
        const txt = rfs(join(seedDir, e.f), 'utf8');
        for (const m of txt.matchAll(/\/images\/[A-Za-z0-9._/-]+\.(?:png|jpg|jpeg|webp|svg)/g)) extra.add('https://alislaam.app' + m[0]);
      }
      for (const u of [...extra].slice(0, 40)) if (!index[u]) await grab(u);
    } catch (e) { console.log('seed image scan skip', e.message); }
    console.log('offline seed files:', Object.keys(index).length);
  } else {
    console.log('WARNING offline seed: live site unreachable at build time');
  }
  wf(join(seedDir, 'index.json'), JSON.stringify(index));
}
