package in.silentkey.piratedweb;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.text.TextUtils;
import android.widget.Button;

import androidx.appcompat.app.AlertDialog;

import com.google.firebase.firestore.DocumentSnapshot;
import com.google.firebase.firestore.FirebaseFirestore;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class AppUpdateChecker {
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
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
            return 1;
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
            msg.append("\n\nPlease update the APK to continue using the app. You can also continue studying immediately on our Web Portal.");
        }

        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;

            AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                    .setTitle(mustLock ? "Update Required" : "Update Available")
                    .setMessage(msg.toString())
                    .setCancelable(!mustLock)
                    .setPositiveButton("Download Update", null)
                    .setNeutralButton("Use Web Portal", null);

            if (mustLock) {
                builder.setNegativeButton("Backup Mirror", null);
            } else {
                builder.setNegativeButton("Later", (d, w) -> d.dismiss());
            }

            AlertDialog dialog = builder.create();
            dialog.setCanceledOnTouchOutside(!mustLock);
            dialog.show();

            Button downloadBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            if (downloadBtn != null) {
                downloadBtn.setOnClickListener(v -> {
                    openUrl(activity, info.apkUrl);
                    if (!mustLock) dialog.dismiss();
                });
            }

            Button webBtn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL);
            if (webBtn != null) {
                webBtn.setOnClickListener(v -> {
                    openUrl(activity, info.webUrl);
                    if (!mustLock) dialog.dismiss();
                });
            }

            if (mustLock) {
                Button backupBtn = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
                if (backupBtn != null) {
                    backupBtn.setOnClickListener(v -> openUrl(activity, info.backupApkUrl));
                }
            }
        });
    }

    private static void openUrl(Activity activity, String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            activity.startActivity(intent);
        } catch (Exception ignored) {}
    }
}
