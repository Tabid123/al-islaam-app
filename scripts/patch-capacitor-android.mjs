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

import android.graphics.Color;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final String LIVE_URL = "https://alislaam.app/?forceHideBadge=true";
    private static final String OFFLINE_URL = "https://localhost/index.html";
    private boolean fallbackShown = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#006f00"));
        getWindow().setNavigationBarColor(Color.parseColor("#006f00"));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        WebView webView = bridge.getWebView();
        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        // Offline: serve the last cached live site when the network is gone,
        // instead of a white error page (Riyokaab white-page fix).
        settings.setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !fallbackShown) {
                    fallbackShown = true;
                    // Bundled branded offline page, never a white page.
                    view.loadUrl(OFFLINE_URL);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith("https://alislaam.app")) {
                    fallbackShown = false;
                }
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
