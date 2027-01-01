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
// Green native splash (white logo on #006f00) for all densities
// Lighten: ONE optimized splash (720x1280 palette PNG ~10KB) instead of
// 11 copies of a 65KB PNG (~720KB). Android scales it per density.
decodeAsset('splash.png', 'android/app/src/main/res/drawable/splash.png');
import { rmSync } from 'node:fs';
for (const d of ['drawable-port-mdpi', 'drawable-port-hdpi', 'drawable-port-xhdpi', 'drawable-port-xxhdpi', 'drawable-port-xxxhdpi', 'drawable-land-mdpi', 'drawable-land-hdpi', 'drawable-land-xhdpi', 'drawable-land-xxhdpi', 'drawable-land-xxxhdpi']) {
  rmSync(join(root, `android/app/src/main/res/${d}/splash.png`), { force: true });
}
// Green status bar / navigation bar / window background (header area)
for (const f of ['android/app/src/main/res/values/styles.xml', 'android/app/src/main/res/values/themes.xml']) {
  if (!ex(join(root, f))) continue;
  let s = rf(join(root, f), 'utf8');
  const items = '<item name="android:statusBarColor">#006f00</item><item name="android:navigationBarColor">#006f00</item><item name="android:windowBackground">#006f00</item><item name="android:windowLightStatusBar">false</item>';
  if (!s.includes('android:statusBarColor')) s = s.replace(/<style name="AppTheme[^"]*"[^>]*>/, (m) => m + items);
  else s = s.replace(/#[0-9a-fA-F]{6}(?=<\/item>)/g, '#006f00');
  wf(join(root, f), s); console.log('green bars', f);
}
// Lighten: drop unused Keyboard plugin from native build
for (const f of ['android/capacitor.settings.gradle', 'android/app/build.gradle', 'android/app/capacitor.build.gradle']) {
  if (!ex(join(root, f))) continue;
  let s = rf(join(root, f), 'utf8');
  const out = s.split('\n').filter((l) => !l.includes('capacitor-keyboard')).join('\n');
  if (out !== s) { wf(join(root, f), out); console.log('removed keyboard plugin from', f); }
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
base = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'app/src/main/res')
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
print('icons quantized')
`);
console.log('optimize-images.py written');
