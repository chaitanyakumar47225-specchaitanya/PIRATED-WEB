package in.silentkey.piratedweb;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public final class DriveApiClient {
    public static final String USER_AGENT = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

    private DriveApiClient() {}

    public static JSONObject getJson(String path, String idToken) throws Exception {
        URL url = new URL(AppConfig.BASE_API_URL + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("User-Agent", USER_AGENT);
        conn.setRequestProperty("X-App-Platform", "android");
        conn.setRequestProperty("X-App-Version", String.valueOf(AppConfig.APP_VERSION_CODE));
        if (idToken != null && !idToken.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
        }

        int status = conn.getResponseCode();
        InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (stream != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
        }
        conn.disconnect();

        JSONObject json = new JSONObject(sb.length() > 0 ? sb.toString() : "{}");
        if (status < 200 || status >= 300) {
            throw new Exception(json.optString("error", "API request failed (" + status + ")"));
        }
        return json;
    }

    public static JSONObject postJson(String path, String idToken, JSONObject payload) throws Exception {
        URL url = new URL(AppConfig.BASE_API_URL + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("User-Agent", USER_AGENT);
        conn.setRequestProperty("X-App-Platform", "android");
        conn.setRequestProperty("X-App-Version", String.valueOf(AppConfig.APP_VERSION_CODE));
        if (idToken != null && !idToken.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
        }

        try (OutputStream os = conn.getOutputStream()) {
            os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
        }

        int status = conn.getResponseCode();
        InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (stream != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
        }
        conn.disconnect();

        JSONObject json = new JSONObject(sb.length() > 0 ? sb.toString() : "{}");
        if (status < 200 || status >= 300) {
            throw new Exception(json.optString("error", "API request failed (" + status + ")"));
        }
        return json;
    }

    public static String requestSignedUrl(String idToken, String fileId, String course, String mode) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("fileId", fileId);
        payload.put("course", course);
        payload.put("mode", mode);

        JSONObject json = postJson("/media/token", idToken, payload);
        String ticketUrl = json.optString("url", json.optString("ticketUrl", ""));
        if (ticketUrl.isEmpty()) {
            throw new Exception("Server returned an empty stream URL.");
        }
        if (ticketUrl.startsWith("http://") || ticketUrl.startsWith("https://")) {
            return ticketUrl;
        }
        return AppConfig.SITE_ORIGIN + (ticketUrl.startsWith("/") ? ticketUrl : "/" + ticketUrl);
    }

    public static String formatDuration(long totalSeconds) {
        long s = Math.max(0, totalSeconds);
        long h = s / 3600;
        long m = (s % 3600) / 60;
        if (h > 0 && m > 0) return h + "h " + m + "m";
        if (h > 0) return h + "h";
        if (m > 0) return m + "m";
        return s > 0 ? "< 1m" : "0m";
    }

    public static boolean isVideoItem(String name, String mimeType, String resourceType) {
        if ("video".equalsIgnoreCase(resourceType)) return true;
        String m = mimeType == null ? "" : mimeType.toLowerCase();
        String n = name == null ? "" : name.toLowerCase();
        return m.startsWith("video/")
                || n.endsWith(".mp4") || n.endsWith(".mkv")
                || n.endsWith(".webm") || n.endsWith(".mov") || n.endsWith(".avi");
    }

    public static boolean isPdfItem(String name, String mimeType, String resourceType) {
        if ("pdf".equalsIgnoreCase(resourceType)) return true;
        String m = mimeType == null ? "" : mimeType.toLowerCase();
        String n = name == null ? "" : name.toLowerCase();
        return "application/pdf".equals(m) || n.endsWith(".pdf");
    }
}
