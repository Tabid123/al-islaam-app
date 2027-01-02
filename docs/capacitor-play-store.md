# Al-Islaam Data — Capacitor Play Store app

Package: `so.daato.alislaamdata` · Name: Al-Islaam Data · Site: https://alislaam.app

Built from the Riyokaab Capacitor shell model, with Riyokaab/Najax data
removed (no OneSignal/Firebase of theirs, no credentials, no cleartext).

## How it works
- Bundled shell (`capacitor-shell/index.html`) is inside the APK/AAB.
- Online: shell opens the live site, so web updates appear in the app
  immediately (same model as Riyokaab).
- Offline: WebView cache (`LOAD_CACHE_ELSE_NETWORK`) serves the last cached
  site; if there is no cache, the bundled branded Somali offline page shows
  with a retry button — never a white page. Live data (packages, payment)
  still needs internet.

## Build (GitHub Actions)
Actions → "Build Al-Islaam Capacitor (Production APK/AAB)" → Run workflow.
Artifacts: `al-islaam-data.apk` + `al-islaam-data.aab`.

## Signing (required for Play)
Add these repo Actions secrets (Settings → Secrets and variables → Actions).
Never put them in the repo or chat:
- `ANDROID_KEYSTORE_BASE64` — base64 of the upload keystore (.jks)
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Without them the build is unsigned and Play will reject it.
Keep the keystore backed up: losing it blocks future updates.
Enable Play App Signing on first upload.

## Still needed before Play submission
- Logo 512x512 (current logo is 128x128; icons are upscaled in CI)
- Store listing, screenshots, privacy policy URL, data-safety form
- Push notifications (OneSignal/Firebase for Al-Islaam) if wanted — not included
