# Účtenkář

A personal Android app for tracking what you spend. Take a photo of a paper receipt,
Claude transcribes it item by item and assigns each item a category, and the app
shows monthly totals. An item keeps the category it got the first time, so repeated
purchases land in the same place. The data stays on the phone; what leaves it is
the receipt photo, sent to the Claude API for transcription.

The app is in Czech and is built for Czech receipts (CZK, Czech VAT rates).

## What it does

- Photos of receipts are queued and transcribed when the phone is online; a queued
  receipt survives closing the app.
- Each transcript is checked (item sums, total, payments, VAT recap). A receipt whose
  numbers do not add up is marked for review instead of being counted silently.
- Likely duplicates are flagged.
- Backup to a ZIP file (data and photos) and restore from it.

## You need your own Claude API key

The app calls the Claude API directly from the phone with a key you enter in its
settings. The key is kept in the Android keystore (via `expo-secure-store`). Each
transcribed receipt is a paid API request billed to that key. Get a key at
[console.anthropic.com](https://console.anthropic.com/).

## Build

Requirements: Node.js, JDK and the Android SDK (`ANDROID_HOME` set).

```bash
npm ci
npm run qa        # typecheck + lint + tests
```

A signed release APK (arm64-v8a) is built into `dist/app.apk`:

```bash
export APP_KEYSTORE=/path/to/release.keystore
export APP_KEYSTORE_PASSWORD=...
export APP_KEY_ALIAS=...
npm run apk
```

The script runs `expo prebuild --clean`, which regenerates the `android/` folder.
It never creates a signing key; make your own with `keytool` and keep it safe —
an update can only be installed over an app signed with the same key.

Built with Expo SDK 57, React Native, expo-router and expo-sqlite.

## License

[MIT](LICENSE)
