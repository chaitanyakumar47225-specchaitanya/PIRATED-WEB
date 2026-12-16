package in.silentkey.piratedweb;

import android.app.Application;

import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;

public class PiratedWebApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        if (FirebaseApp.getApps(this).isEmpty()) {
            FirebaseOptions options = new FirebaseOptions.Builder()
                    .setApiKey(AppConfig.FIREBASE_API_KEY)
                    .setApplicationId(AppConfig.FIREBASE_APP_ID)
                    .setProjectId(AppConfig.FIREBASE_PROJECT_ID)
                    .setStorageBucket(AppConfig.FIREBASE_STORAGE_BUCKET)
                    .build();
            FirebaseApp.initializeApp(this, options);
        }
    }
}
