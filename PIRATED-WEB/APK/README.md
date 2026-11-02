# PIRATED WEB — Native Android Client

This is the standalone native Android application for **PIRATED WEB** (`in.silentkey.piratedweb`).
It communicates directly with Firebase (`awesome-f9dcf`) and Google Drive without relying on a web wrapper.

## Architecture & Features
- **Zero Website Dependency**: Native Android views and activities, native Firebase Authentication and Firestore SDK integration.
- **Google Drive Course Structure**: Direct support for Class 11 PCM (`146Q9WQnlbVNlkG1yK37tG7dheABsqrvv`) and Class 12 PCM (`1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx`).
- **Class 11 Categories**: Includes all 10 native categories (Physics, Chemistry, Math, English, Test, Session, Planner, Info, Batcheet Session, Backlog Marathon).
- **Native Video Player**: Built using AndroidX Media3 / ExoPlayer with custom speed controls (0.75x, 1.0x, 1.25x, 1.5x) and 10-second skip buttons.

## How to Build the APK
1. Open this `APK/` directory in **Android Studio** (or open the root project).
2. Download your `google-services.json` from your Firebase Console (`awesome-f9dcf`) and place it in the `APK/app/` folder.
3. In Android Studio, click **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
4. The compiled APK will be generated at `app/build/outputs/apk/release/app-release.apk` (or `debug`).
