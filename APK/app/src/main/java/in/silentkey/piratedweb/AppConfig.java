package in.silentkey.piratedweb;

public final class AppConfig {
    public static final String APP_NAME = "PIRATED WEB";
    public static final String SITE_ORIGIN = "https://pirated.silent-key.in";
    public static final String PRIMARY_WEB_URL = "https://pirated.silent-key.in";
    public static final String BACKUP_WEB_URL = "https://pirated-web.netlify.app";
    public static final String BASE_API_URL = SITE_ORIGIN + "/api/v2";
    public static final int APP_VERSION_CODE = 10;

    // Public Firebase client config (never store service-account keys in an APK)
    public static final String FIREBASE_API_KEY = "AIzaSyCmO1d4oQfAiQkplLPfIbcinzefOJONksU";
    public static final String FIREBASE_APP_ID = "1:260369863427:web:08180b78ccaaf152348f36";
    public static final String FIREBASE_PROJECT_ID = "awesome-f9dcf";
    public static final String FIREBASE_STORAGE_BUCKET = "awesome-f9dcf.firebasestorage.app";
    public static final String AUTH_EMAIL_DOMAIN = "users.awesome-f9dcf.web.app";

    // 2x-encoded lectures: UI 1x plays at actual 0.5x; real lecture duration = 2x raw file duration
    public static final float ACTUAL_SPEED_FACTOR = 0.5f;
    public static final int ENCODED_SPEED_MULTIPLIER = 2;

    private AppConfig() {}
}
