package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.view.View;
import android.widget.Button;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.firestore.DocumentSnapshot;
import com.google.firebase.firestore.FirebaseFirestore;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.AppUpdateChecker;
import in.silentkey.piratedweb.BacklogAlarmHelper;
import in.silentkey.piratedweb.DriveApiClient;
import in.silentkey.piratedweb.R;

public class DashboardActivity extends AppCompatActivity {

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;

    private String userName;
    private String userLogin;
    private String userRole;
    private ArrayList<String> allowedCourses = new ArrayList<>();
    private final Map<String, String> courseLabels = new HashMap<>();
    private String activeCourse = "11_pcm";

    private TextView welcomeText, courseBadgeText, dashCompletedText, dashBacklogText, dashAlarmBadge, dashWatchedText;
    private TextView resumeTitleText, resumeMetaText;
    private ProgressBar dashProgressBar, resumeProgressBar;
    private LinearLayout studyTrackerCard, resumeCard;
    private Button resumeLectureButton;
    private HorizontalScrollView courseSwitcherScroll;
    private LinearLayout courseSwitcherContainer;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_dashboard);
        setTitle("PIRATED WEB");
        AppUpdateChecker.checkForUpdates(this, true);

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        courseLabels.put("11_pcm", "Class 11 PCM");
        courseLabels.put("12_pcm", "Class 12 PCM");

        userName = getIntent().getStringExtra("user_name");
        userLogin = getIntent().getStringExtra("user_login");
        userRole = getIntent().getStringExtra("user_role");
        ArrayList<String> passedCourses = getIntent().getStringArrayListExtra("user_courses");
        if (passedCourses != null && !passedCourses.isEmpty()) {
            allowedCourses = passedCourses;
        } else {
            allowedCourses.add("11_pcm");
        }
        activeCourse = allowedCourses.get(0);

        welcomeText = findViewById(R.id.welcomeText);
        courseBadgeText = findViewById(R.id.courseBadgeText);
        dashCompletedText = findViewById(R.id.dashCompletedText);
        studyTrackerCard = findViewById(R.id.studyTrackerCard);
        dashBacklogText = findViewById(R.id.dashBacklogText);
        dashAlarmBadge = findViewById(R.id.dashAlarmBadge);
        dashWatchedText = findViewById(R.id.dashWatchedText);
        dashProgressBar = findViewById(R.id.dashProgressBar);
        resumeCard = findViewById(R.id.resumeCard);
        resumeTitleText = findViewById(R.id.resumeTitleText);
        resumeMetaText = findViewById(R.id.resumeMetaText);
        resumeProgressBar = findViewById(R.id.resumeProgressBar);
        resumeLectureButton = findViewById(R.id.resumeLectureButton);
        courseSwitcherScroll = findViewById(R.id.courseSwitcherScroll);
        courseSwitcherContainer = findViewById(R.id.courseSwitcherContainer);

        welcomeText.setText("Welcome, " + (userName != null ? userName : "Student") + "!");

        findViewById(R.id.openClassesButton).setOnClickListener(v -> {
            Intent intent = new Intent(this, CourseBrowserActivity.class);
            intent.putExtra("course", activeCourse);
            intent.putExtra("course_label", labelForCourse(activeCourse));
            startActivity(intent);
        });

        Button openAdminBtn = findViewById(R.id.openAdminButton);
        if ("admin".equals(userRole)) {
            openAdminBtn.setVisibility(View.VISIBLE);
            openAdminBtn.setOnClickListener(v -> startActivity(new Intent(this, AdminActivity.class)));
        }

        findViewById(R.id.dashPrimaryWebBtn).setOnClickListener(v ->
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(AppConfig.PRIMARY_WEB_URL))));
        findViewById(R.id.dashBackupWebBtn).setOnClickListener(v ->
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(AppConfig.BACKUP_WEB_URL))));
        findViewById(R.id.openAccountButton).setOnClickListener(v -> {
            Intent intent = new Intent(this, AccountActivity.class);
            intent.putExtra("user_name", userName);
            intent.putExtra("user_login", userLogin);
            intent.putExtra("user_role", userRole);
            intent.putStringArrayListExtra("user_courses", allowedCourses);
            startActivity(intent);
        });

        findViewById(R.id.logoutButton).setOnClickListener(v -> {
            mAuth.signOut();
            Intent intent = new Intent(this, LoginActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            startActivity(intent);
            finish();
        });

        loadCourseCatalog();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mAuth.getCurrentUser() != null) {
            loadProgressAndBacklog();
        }
    }

    private String labelForCourse(String cid) {
        String lbl = courseLabels.get(cid);
        return lbl != null ? lbl : cid;
    }

    private void loadCourseCatalog() {
        mDb.collection("courses").get().addOnSuccessListener(snap -> {
            ArrayList<String> adminCourses = new ArrayList<>();
            for (DocumentSnapshot d : snap.getDocuments()) {
                String id = d.getId();
                String name = d.getString("name");
                if (name != null && !name.isEmpty()) {
                    courseLabels.put(id, name);
                }
                adminCourses.add(id);
            }
            if ("admin".equals(userRole) && !adminCourses.isEmpty()) {
                allowedCourses = adminCourses;
                if (!allowedCourses.contains(activeCourse)) {
                    activeCourse = allowedCourses.get(0);
                }
            }
            renderCourseSwitcher();
            loadProgressAndBacklog();
        }).addOnFailureListener(e -> {
            renderCourseSwitcher();
            loadProgressAndBacklog();
        });
    }

    private void renderCourseSwitcher() {
        courseBadgeText.setText("Active course: " + labelForCourse(activeCourse));
        if (allowedCourses.size() <= 1) {
            courseSwitcherScroll.setVisibility(View.GONE);
            return;
        }
        courseSwitcherScroll.setVisibility(View.VISIBLE);
        courseSwitcherContainer.removeAllViews();
        for (String cid : allowedCourses) {
            Button btn = new Button(this);
            btn.setText(labelForCourse(cid));
            btn.setAllCaps(false);
            boolean isSelected = cid.equals(activeCourse);
            btn.setAlpha(isSelected ? 1.0f : 0.65f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
            );
            lp.setMarginEnd(16);
            btn.setLayoutParams(lp);
            btn.setOnClickListener(v -> {
                if (!cid.equals(activeCourse)) {
                    activeCourse = cid;
                    renderCourseSwitcher();
                    loadProgressAndBacklog();
                }
            });
            courseSwitcherContainer.addView(btn);
        }
    }

    @SuppressWarnings("unchecked")
    private void loadProgressAndBacklog() {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        dashCompletedText.setText("Loading lectures…");

        mDb.collection("users").document(user.getUid()).get().addOnSuccessListener(userSnap -> {
            Map<String, Object> rawProgress = (Map<String, Object>) userSnap.get("videoProgress");
            Map<String, Map<String, Object>> progressMap = new HashMap<>();
            if (rawProgress != null) {
                for (Map.Entry<String, Object> entry : rawProgress.entrySet()) {
                    if (entry.getValue() instanceof Map) {
                        progressMap.put(entry.getKey(), (Map<String, Object>) entry.getValue());
                    }
                }
            }

            mDb.collection("courseContent")
                    .whereEqualTo("course", activeCourse)
                    .get()
                    .addOnSuccessListener(contentSnap -> {
                        int totalVideos = 0;
                        int completedVideos = 0;
                        long totalRealSec = 0;
                        long watchedRealSec = 0;

                        String fallbackFileId = null;
                        String fallbackTitle = null;
                        long fallbackRawWatched = 0L;
                        long fallbackRawDur = 0L;
                        long fallbackUpdatedAt = -1L;

                        for (DocumentSnapshot d : contentSnap.getDocuments()) {
                            String itemType = d.getString("itemType");
                            if ("folder".equals(itemType) || "course-root".equals(itemType)) continue;
                            String name = d.getString("name");
                            String mime = d.getString("mimeType");
                            String rType = d.getString("resourceType");
                            if (!DriveApiClient.isVideoItem(name, mime, rType)) continue;

                            totalVideos++;
                            String fileId = d.getString("driveFileId");
                            Map<String, Object> rec = fileId != null ? progressMap.get(fileId) : null;

                            long rawDur = d.getLong("durationSeconds") != null ? d.getLong("durationSeconds") : 0L;
                            if (rawDur <= 0 && rec != null && rec.get("duration") instanceof Number) {
                                rawDur = ((Number) rec.get("duration")).longValue();
                            }
                            if (rawDur <= 0) {
                                long size = d.getLong("size") != null ? d.getLong("size") : 0L;
                                rawDur = size > 0 ? Math.max(300L, Math.min(10800L, size / 120000L)) : 2700L;
                            }

                            long realDur = rawDur * AppConfig.ENCODED_SPEED_MULTIPLIER;
                            boolean done = rec != null && Boolean.TRUE.equals(rec.get("completed"));
                            long rawWatched = (rec != null && rec.get("watched") instanceof Number)
                                    ? ((Number) rec.get("watched")).longValue()
                                    : 0L;
                            long realWatched = done ? realDur : Math.min(realDur, rawWatched * AppConfig.ENCODED_SPEED_MULTIPLIER);

                            if (!done && rawWatched > 5 && fileId != null) {
                                long upd = (rec != null && rec.get("updatedAt") instanceof Number)
                                        ? ((Number) rec.get("updatedAt")).longValue()
                                        : 0L;
                                if (upd >= fallbackUpdatedAt) {
                                    fallbackUpdatedAt = upd;
                                    fallbackFileId = fileId;
                                    fallbackTitle = name != null ? name : "Lecture";
                                    fallbackRawWatched = rawWatched;
                                    fallbackRawDur = rawDur;
                                }
                            }

                            if (done) completedVideos++;
                            totalRealSec += realDur;
                            watchedRealSec += realWatched;
                        }

                        long backlogSec = Math.max(0L, totalRealSec - watchedRealSec);
                        int pct = totalVideos > 0 ? Math.round((completedVideos * 100f) / totalVideos) : 0;

                        dashCompletedText.setText(completedVideos + " / " + totalVideos + " lectures completed (" + pct + "%)");
                        dashProgressBar.setProgress(pct);
                        if (backlogSec < 60) {
                            dashBacklogText.setText("0m backlog · All caught up!");
                        } else {
                            dashBacklogText.setText(DriveApiClient.formatDuration(backlogSec) + " backlog ("
                                    + DriveApiClient.formatDuration(Math.round(backlogSec / 1.5)) + " at 1.5× · "
                                    + DriveApiClient.formatDuration(backlogSec / 2) + " at 2×)");
                        }
                        BacklogAlarmHelper.Tier tier = BacklogAlarmHelper.resolveTier(backlogSec, false);
                        BacklogAlarmHelper.applyToCard(studyTrackerCard, dashAlarmBadge, dashBacklogText, dashProgressBar, tier);
                        dashWatchedText.setText("Watched " + DriveApiClient.formatDuration(watchedRealSec)
                                + " of " + DriveApiClient.formatDuration(totalRealSec) + " total");

                        // Populate home-screen Continue Watching / Resume Lecture card
                        Map<String, Object> lastWatched = (Map<String, Object>) userSnap.get("lastWatched");
                        String rFileId = null;
                        String rTitle = null;
                        String rCourse = activeCourse;
                        long rRawTime = 0L;
                        long rRawDur = 0L;

                        if (lastWatched != null && lastWatched.get("fileId") instanceof String) {
                            String lwCourse = lastWatched.get("course") instanceof String ? (String) lastWatched.get("course") : activeCourse;
                            if (activeCourse.equals(lwCourse) || "admin".equals(userRole)) {
                                rFileId = (String) lastWatched.get("fileId");
                                rTitle = lastWatched.get("title") instanceof String ? (String) lastWatched.get("title") : "Resume Lecture";
                                rCourse = lwCourse;
                                rRawTime = lastWatched.get("time") instanceof Number ? ((Number) lastWatched.get("time")).longValue() : 0L;
                                rRawDur = lastWatched.get("duration") instanceof Number ? ((Number) lastWatched.get("duration")).longValue() : 0L;
                            }
                        }
                        if (rFileId == null && fallbackFileId != null) {
                            rFileId = fallbackFileId;
                            rTitle = fallbackTitle;
                            rCourse = activeCourse;
                            rRawTime = fallbackRawWatched;
                            rRawDur = fallbackRawDur;
                        }

                        if (rFileId != null && !rFileId.isEmpty()) {
                            final String launchId = rFileId;
                            final String launchTitle = rTitle != null ? rTitle : "Lecture";
                            final String launchCourse = rCourse;
                            final long launchDur = rRawDur;
                            long realCur = rRawTime * AppConfig.ENCODED_SPEED_MULTIPLIER;
                            long realTot = Math.max(1L, rRawDur * AppConfig.ENCODED_SPEED_MULTIPLIER);
                            int rPct = rRawDur > 0 ? Math.min(100, Math.max(0, (int) Math.round((rRawTime * 100.0) / rRawDur))) : 0;
                            resumeTitleText.setText(launchTitle);
                            resumeProgressBar.setProgress(rPct);
                            resumeMetaText.setText("Watched " + DriveApiClient.formatDuration(realCur)
                                    + (rRawDur > 0 ? " of " + DriveApiClient.formatDuration(realTot) + " (" + rPct + "%)" : ""));
                            resumeLectureButton.setOnClickListener(v -> {
                                Intent intent = new Intent(DashboardActivity.this, VideoPlayerActivity.class);
                                intent.putExtra("file_id", launchId);
                                intent.putExtra("file_name", launchTitle);
                                intent.putExtra("course", launchCourse);
                                intent.putExtra("duration_seconds", launchDur);
                                startActivity(intent);
                            });
                            resumeCard.setVisibility(View.VISIBLE);
                        } else {
                            resumeCard.setVisibility(View.GONE);
                        }
                    })
                    .addOnFailureListener(e -> dashCompletedText.setText("Could not load course progress."));
        });
    }
}
