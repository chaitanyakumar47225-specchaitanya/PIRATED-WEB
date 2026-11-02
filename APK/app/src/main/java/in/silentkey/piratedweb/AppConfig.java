package in.silentkey.piratedweb;

public final class AppConfig {
    public static final String APP_NAME = "PIRATED WEB";
    public static final String FIREBASE_PROJECT_ID = "awesome-f9dcf";
    public static final String AUTH_EMAIL_DOMAIN = "users.awesome-f9dcf.web.app";
    public static final String BASE_API_URL = "https://pirated.silent-key.in/api";

    // Google Drive Course Folders
    public static final String DRIVE_ROOT_FOLDER_ID = "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu";
    public static final String DRIVE_CLASS_11_FOLDER_ID = "146Q9WQnlbVNlkG1yK37tG7dheABsqrvv";
    public static final String DRIVE_CLASS_12_FOLDER_ID = "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";

    // Class 11 Subjects & Content Categories from Google Drive
    public static final String[] CLASS_11_CATEGORIES = new String[]{
        "PHYSICS", "CHEMISTRY", "MATH", "ENGLISH", "TEST",
        "SESSION", "PLANNER", "INFO", "BATCHEET SESSION", "backlog marathon"
    };

    private AppConfig() {}
}
