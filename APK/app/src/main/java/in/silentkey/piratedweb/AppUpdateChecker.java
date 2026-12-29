package in.silentkey.piratedweb;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AlertDialog;
import androidx.core.content.FileProvider;

import com.google.firebase.firestore.DocumentSnapshot;
import com.google.firebase.firestore.FirebaseFirestore;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class AppUpdateChecker {
    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();
    private static final String PRIMARY_VERSION_URL = AppConfig.PRIMARY_WEB_URL + "/apk-version.json";
    private static final String BACKUP_VERSION_URL = AppConfig.BACKUP_WEB_URL + "/apk-version.json";
    private static final String DEFAULT_APK_URL = AppConfig.PRIMARY_WEB_URL + "/PIRATED.apk";
    private static final String DEFAULT_BACKUP_APK_URL = AppConfig.BACKUP_WEB_URL + "/PIRATED.apk";

    private AppUpdateChecker() {}

    public static class UpdateInfo {
        public int latestVersionCode;
        public int minRequiredVersionCode;
        public String latestVersionName = "";
        public boolean forceUpdate;
        public String apkUrl = DEFAULT_APK_URL;
        public String backupApkUrl = DEFAULT_BACKUP_APK_URL;
        public String webUrl = AppConfig.PRIMARY_WEB_URL;
        public String changelog = "";
    }

    public static long getInstalledVersionCode(Activity activity) {
        try {
            PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            return pi.versionCode;
        } catch (Exception e) {
            return AppConfig.APP_VERSION_CODE;
        }
    }

    public static String getInstalledVersionName(Activity activity) {
        try {
            PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "unknown";
        } catch (Exception e) {
            return "unknown";
        }
    }

    public static void checkForUpdates(Activity activity, boolean includeFirestore) {
        if (activity == null || activity.isFinishing()) return;
        final long currentCode = getInstalledVersionCode(activity);
        final String currentName = getInstalledVersionName(activity);

        EXECUTOR.execute(() -> {
            UpdateInfo remote = fetchJsonInfo(PRIMARY_VERSION_URL);
            if (remote == null) {
                remote = fetchJsonInfo(BACKUP_VERSION_URL);
            }
            final UpdateInfo baseInfo = remote;

            if (includeFirestore) {
                try {
                    FirebaseFirestore.getInstance()
                            .collection("settings")
                            .document("dashboard")
                            .get()
                            .addOnSuccessListener(doc -> {
                                UpdateInfo merged = mergeWithFirestore(baseInfo, doc);
                                evaluateAndPrompt(activity, currentCode, currentName, merged);
                            })
                            .addOnFailureListener(err -> evaluateAndPrompt(activity, currentCode, currentName, baseInfo));
                } catch (Exception ignored) {
                    evaluateAndPrompt(activity, currentCode, currentName, baseInfo);
                }
            } else {
                evaluateAndPrompt(activity, currentCode, currentName, baseInfo);
            }
        });
    }

    private static UpdateInfo fetchJsonInfo(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr + "?t=" + System.currentTimeMillis());
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return null;

            StringBuilder sb = new StringBuilder();
            try (InputStream is = conn.getInputStream();
                 BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }

            JSONObject json = new JSONObject(sb.toString());
            UpdateInfo info = new UpdateInfo();
            info.latestVersionCode = json.optInt("latestVersionCode", 0);
            info.minRequiredVersionCode = json.optInt("minRequiredVersionCode", 0);
            info.latestVersionName = json.optString("latestVersionName", "");
            info.forceUpdate = json.optBoolean("forceUpdate", false);
            String apk = json.optString("apkUrl", "").trim();
            if (!apk.isEmpty()) info.apkUrl = apk;
            String backup = json.optString("backupApkUrl", "").trim();
            if (!backup.isEmpty()) info.backupApkUrl = backup;
            String web = json.optString("webUrl", "").trim();
            if (!web.isEmpty()) info.webUrl = web;
            info.changelog = json.optString("changelog", "").trim();
            return info;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static UpdateInfo mergeWithFirestore(UpdateInfo base, DocumentSnapshot doc) {
        if (doc == null || !doc.exists()) return base;
        UpdateInfo info = base != null ? base : new UpdateInfo();

        Long fsLatest = doc.getLong("apkLatestVersionCode");
        if (fsLatest != null && fsLatest.intValue() > info.latestVersionCode) {
            info.latestVersionCode = fsLatest.intValue();
        }
        Long fsMin = doc.getLong("apkMinVersionCode");
        if (fsMin != null && fsMin.intValue() > info.minRequiredVersionCode) {
            info.minRequiredVersionCode = fsMin.intValue();
        }
        String fsName = doc.getString("apkLatestVersionName");
        if (!TextUtils.isEmpty(fsName)) {
            info.latestVersionName = fsName.trim();
        }
        Boolean fsForce = doc.getBoolean("apkForceUpdate");
        if (Boolean.TRUE.equals(fsForce)) {
            info.forceUpdate = true;
        }
        String fsUrl = doc.getString("apkDownloadUrl");
        if (!TextUtils.isEmpty(fsUrl) && fsUrl.trim().startsWith("https://")) {
            info.apkUrl = fsUrl.trim();
        }
        String fsMsg = doc.getString("apkUpdateMessage");
        if (!TextUtils.isEmpty(fsMsg)) {
            info.changelog = fsMsg.trim();
        }
        return info;
    }

    private static void evaluateAndPrompt(Activity activity, long currentCode, String currentName, UpdateInfo info) {
        if (info == null || activity == null || activity.isFinishing()) return;
        int targetCode = Math.max(info.latestVersionCode, info.minRequiredVersionCode);
        if (targetCode <= currentCode) return;

        final boolean mustLock = info.forceUpdate || currentCode < info.minRequiredVersionCode;
        final String versionLabel = !TextUtils.isEmpty(info.latestVersionName)
                ? "v" + info.latestVersionName + " (build " + targetCode + ")"
                : "build " + targetCode;

        StringBuilder msg = new StringBuilder();
        msg.append("A newer version of ").append(AppConfig.APP_NAME).append(" is available.\n\n")
                .append("Installed: v").append(currentName).append(" (build ").append(currentCode).append(")\n")
                .append("Latest: ").append(versionLabel);
        if (!TextUtils.isEmpty(info.changelog)) {
            msg.append("\n\nWhat's new:\n").append(info.changelog);
        }
        if (mustLock) {
            msg.append("\n\nTap 'Download & Install' to update directly inside the app, or open the Web Portal to continue studying immediately.");
        }
        if (currentCode <= 10) {
            msg.append("\n\nNote: If Android shows a 'package conflict' error (only when upgrading from v8.17.1 or older), uninstall the old app once and install the new APK via Browser Download. All v8.17.2+ updates install automatically without conflict.");
        }

        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;

            LinearLayout container = new LinearLayout(activity);
            container.setOrientation(LinearLayout.VERTICAL);
            container.setPadding(48, 28, 48, 12);

            TextView messageTv = new TextView(activity);
            messageTv.setText(msg.toString());
            messageTv.setTextSize(14f);
            container.addView(messageTv);

            ProgressBar progressBar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
            progressBar.setMax(100);
            progressBar.setProgress(0);
            progressBar.setVisibility(View.GONE);
            LinearLayout.LayoutParams pbLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            pbLp.topMargin = 24;
            container.addView(progressBar, pbLp);

            TextView progressLabel = new TextView(activity);
            progressLabel.setTextSize(12f);
            progressLabel.setVisibility(View.GONE);
            LinearLayout.LayoutParams lblLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lblLp.topMargin = 8;
            container.addView(progressLabel, lblLp);

            AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                    .setTitle(mustLock ? "Update Required" : "Update Available")
                    .setView(container)
                    .setCancelable(!mustLock)
                    .setPositiveButton("Download & Install", null)
                    .setNeutralButton("Use Web Portal", null);

            if (mustLock) {
                builder.setNegativeButton("Browser Download", null);
            } else {
                builder.setNegativeButton("Later", (d, w) -> d.dismiss());
            }

            AlertDialog dialog = builder.create();
            dialog.setCanceledOnTouchOutside(!mustLock);
            dialog.show();

            Button downloadBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            if (downloadBtn != null) {
                downloadBtn.setOnClickListener(v -> startInAppApkDownload(
                        activity, info, downloadBtn, progressBar, progressLabel));
            }

            Button webBtn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL);
            if (webBtn != null) {
                webBtn.setOnClickListener(v -> {
                    openUrl(activity, info.webUrl);
                    if (!mustLock) dialog.dismiss();
                });
            }

            if (mustLock) {
                Button browserBtn = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
                if (browserBtn != null) {
                    browserBtn.setOnClickListener(v -> openUrl(activity, info.apkUrl));
                }
            }
        });
    }

    private static void startInAppApkDownload(
            Activity activity,
            UpdateInfo info,
            Button downloadBtn,
            ProgressBar progressBar,
            TextView progressLabel
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(activity, "Allow 'Install unknown apps' for PIRATED WEB, then return and tap Download & Install.", Toast.LENGTH_LONG).show();
            try {
                Intent permIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(permIntent);
            } catch (Exception e) {
                openUrl(activity, info.apkUrl);
            }
            return;
        }

        downloadBtn.setEnabled(false);
        downloadBtn.setText("Downloading…");
        progressBar.setVisibility(View.VISIBLE);
        progressBar.setIndeterminate(true);
        progressLabel.setVisibility(View.VISIBLE);
        progressLabel.setText("Connecting to update server…");

        EXECUTOR.execute(() -> {
            File outDir = new File(activity.getCacheDir(), "updates");
            if (!outDir.exists()) outDir.mkdirs();
            File apkFile = new File(outDir, "PIRATED-update.apk");

            boolean ok = downloadFileWithProgress(activity, info.apkUrl, apkFile, progressBar, progressLabel);
            if (!ok && !TextUtils.isEmpty(info.backupApkUrl) && !info.backupApkUrl.equals(info.apkUrl)) {
                activity.runOnUiThread(() -> progressLabel.setText("Primary slow, trying backup mirror…"));
                ok = downloadFileWithProgress(activity, info.backupApkUrl, apkFile, progressBar, progressLabel);
            }

            final boolean downloaded = ok;
            activity.runOnUiThread(() -> {
                if (activity.isFinishing() || activity.isDestroyed()) return;
                downloadBtn.setEnabled(true);
                if (downloaded && apkFile.exists() && apkFile.length() > 100_000) {
                    downloadBtn.setText("Install Update");
                    progressBar.setIndeterminate(false);
                    progressBar.setProgress(100);
                    progressLabel.setText("Download complete! Launching installer…");
                    launchApkInstaller(activity, apkFile, info.apkUrl);
                } else {
                    downloadBtn.setText("Retry Download");
                    progressBar.setVisibility(View.GONE);
                    progressLabel.setText("In-app download failed. Tap Retry or Browser Download.");
                }
            });
        });
    }

    private static boolean downloadFileWithProgress(
            Activity activity,
            String urlStr,
            File outFile,
            ProgressBar progressBar,
            TextView progressLabel
    ) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return false;

            long totalBytes = conn.getContentLengthLong();
            try (InputStream is = conn.getInputStream();
                 FileOutputStream fos = new FileOutputStream(outFile)) {
                byte[] buf = new byte[16384];
                long downloaded = 0;
                int read;
                long lastUiUpdate = 0;
                while ((read = is.read(buf)) != -1) {
                    fos.write(buf, 0, read);
                    downloaded += read;
                    long now = System.currentTimeMillis();
                    if (now - lastUiUpdate >= 180) {
                        lastUiUpdate = now;
                        final long dl = downloaded;
                        activity.runOnUiThread(() -> {
                            if (totalBytes > 0) {
                                int pct = (int) Math.min(100, (dl * 100L) / totalBytes);
                                progressBar.setIndeterminate(false);
                                progressBar.setProgress(pct);
                                progressLabel.setText(String.format(Locale.US,
                                        "Downloading… %d%% (%.1f / %.1f MB)",
                                        pct, dl / (1024f * 1024f), totalBytes / (1024f * 1024f)));
                            } else {
                                progressBar.setIndeterminate(true);
                                progressLabel.setText(String.format(Locale.US,
                                        "Downloading… %.1f MB", dl / (1024f * 1024f)));
                            }
                        });
                    }
                }
                fos.flush();
            }
            return true;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void launchApkInstaller(Activity activity, File apkFile, String fallbackUrl) {
        try {
            Uri apkUri = FileProvider.getUriForFile(
                    activity,
                    activity.getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(installIntent);
        } catch (Exception e) {
            Toast.makeText(activity, "Opening browser installer instead…", Toast.LENGTH_SHORT).show();
            openUrl(activity, fallbackUrl);
        }
    }

    private static void openUrl(Activity activity, String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            activity.startActivity(intent);
        } catch (Exception ignored) {}
    }
}
