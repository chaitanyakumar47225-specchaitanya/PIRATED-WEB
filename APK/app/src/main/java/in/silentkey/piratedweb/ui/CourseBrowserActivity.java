package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.text.TextUtils;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.firestore.DocumentSnapshot;
import com.google.firebase.firestore.FieldValue;
import com.google.firebase.firestore.FirebaseFirestore;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.BacklogAlarmHelper;
import in.silentkey.piratedweb.DriveApiClient;
import in.silentkey.piratedweb.R;

public class CourseBrowserActivity extends AppCompatActivity {

    private static class DriveItem {
        String driveFileId;
        String parentFolderId;
        String name;
        String itemType;
        String mimeType;
        String resourceType;
        long size;
        long durationSeconds;
    }

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private String course;
    private String courseLabel;
    private final List<DriveItem> allItems = new ArrayList<>();
    private final Map<String, Map<String, Object>> progressMap = new HashMap<>();
    private final Deque<DriveItem> folderStack = new ArrayDeque<>();
    private DriveItem rootItem;

    private TextView breadcrumbText, folderStatsText, folderAlarmBadge, emptyText;
    private LinearLayout folderStatsCard;
    private ProgressBar progressBar;
    private RecyclerView recyclerView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_course_browser);

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        course = getIntent().getStringExtra("course");
        courseLabel = getIntent().getStringExtra("course_label");
        if (course == null || course.isEmpty()) course = "11_pcm";
        setTitle(courseLabel != null && !courseLabel.isEmpty() ? courseLabel : course);

        breadcrumbText = findViewById(R.id.breadcrumbText);
        folderStatsCard = findViewById(R.id.folderStatsCard);
        folderStatsText = findViewById(R.id.folderStatsText);
        folderAlarmBadge = findViewById(R.id.folderAlarmBadge);
        emptyText = findViewById(R.id.browserEmptyText);
        progressBar = findViewById(R.id.browserProgressBar);
        recyclerView = findViewById(R.id.categoryRecyclerView);
        recyclerView.setLayoutManager(new LinearLayoutManager(this));

        loadData();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!allItems.isEmpty()) {
            refreshUserProgressOnly();
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (folderStack.size() > 1) {
            folderStack.pop();
            renderCurrentFolder();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
    }

    @SuppressWarnings("unchecked")
    private void refreshUserProgressOnly() {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        mDb.collection("users").document(user.getUid()).get().addOnSuccessListener(userSnap -> {
            progressMap.clear();
            Map<String, Object> raw = (Map<String, Object>) userSnap.get("videoProgress");
            if (raw != null) {
                for (Map.Entry<String, Object> e : raw.entrySet()) {
                    if (e.getValue() instanceof Map) {
                        progressMap.put(e.getKey(), (Map<String, Object>) e.getValue());
                    }
                }
            }
            renderCurrentFolder();
        });
    }

    @SuppressWarnings("unchecked")
    private void loadData() {
        progressBar.setVisibility(View.VISIBLE);
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;

        mDb.collection("users").document(user.getUid()).get().addOnSuccessListener(userSnap -> {
            progressMap.clear();
            Map<String, Object> raw = (Map<String, Object>) userSnap.get("videoProgress");
            if (raw != null) {
                for (Map.Entry<String, Object> e : raw.entrySet()) {
                    if (e.getValue() instanceof Map) {
                        progressMap.put(e.getKey(), (Map<String, Object>) e.getValue());
                    }
                }
            }

            mDb.collection("courseContent")
                    .whereEqualTo("course", course)
                    .get()
                    .addOnSuccessListener(snap -> {
                        progressBar.setVisibility(View.GONE);
                        allItems.clear();
                        rootItem = null;
                        for (DocumentSnapshot d : snap.getDocuments()) {
                            DriveItem item = new DriveItem();
                            item.driveFileId = d.getString("driveFileId");
                            item.parentFolderId = d.getString("parentFolderId");
                            item.name = d.getString("name") != null ? d.getString("name") : "Untitled";
                            item.itemType = d.getString("itemType") != null ? d.getString("itemType") : "file";
                            item.mimeType = d.getString("mimeType");
                            item.resourceType = d.getString("resourceType");
                            item.size = d.getLong("size") != null ? d.getLong("size") : 0L;
                            item.durationSeconds = d.getLong("durationSeconds") != null ? d.getLong("durationSeconds") : 0L;
                            allItems.add(item);
                            if ("course-root".equals(item.itemType)) {
                                rootItem = item;
                            }
                        }
                        if (allItems.isEmpty()) {
                            emptyText.setText("No synchronised folders found yet. Ask admin to run Drive Sync.");
                            emptyText.setVisibility(View.VISIBLE);
                            return;
                        }
                        if (rootItem == null) {
                            DriveItem synth = new DriveItem();
                            synth.driveFileId = "__virtual_root__";
                            synth.name = courseLabel != null && !courseLabel.isEmpty() ? courseLabel : course;
                            synth.itemType = "course-root";
                            rootItem = synth;
                        }
                        folderStack.clear();
                        folderStack.push(rootItem);
                        renderCurrentFolder();
                    })
                    .addOnFailureListener(e -> {
                        progressBar.setVisibility(View.GONE);
                        emptyText.setText("Could not load folders: " + e.getMessage());
                        emptyText.setVisibility(View.VISIBLE);
                    });
        });
    }

    private void renderCurrentFolder() {
        DriveItem current = folderStack.peek();
        if (current == null) return;

        List<String> crumbs = new ArrayList<>();
        for (DriveItem f : folderStack) crumbs.add(f.name);
        Collections.reverse(crumbs);
        breadcrumbText.setText(TextUtils.join(" / ", crumbs));

        List<DriveItem> children = new ArrayList<>();
        for (DriveItem item : allItems) {
            if (!"course-root".equals(item.itemType)
                    && current.driveFileId != null
                    && current.driveFileId.equals(item.parentFolderId)) {
                children.add(item);
            }
        }
        // Fallback at root level if course-root driveFileId doesn't match top-level parentFolderId
        if (children.isEmpty() && folderStack.size() == 1) {
            Set<String> folderIds = new HashSet<>();
            for (DriveItem item : allItems) {
                if ("folder".equals(item.itemType) && item.driveFileId != null) {
                    folderIds.add(item.driveFileId);
                }
            }
            for (DriveItem item : allItems) {
                if (!"course-root".equals(item.itemType) && !folderIds.contains(item.parentFolderId)) {
                    children.add(item);
                }
            }
        }

        int videosInFolder = 0;
        int doneInFolder = 0;
        long folderBacklogSec = 0L;
        for (DriveItem item : children) {
            if (!"folder".equals(item.itemType) && DriveApiClient.isVideoItem(item.name, item.mimeType, item.resourceType)) {
                videosInFolder++;
                Map<String, Object> rec = progressMap.get(item.driveFileId);
                boolean done = rec != null && Boolean.TRUE.equals(rec.get("completed"));
                if (done) {
                    doneInFolder++;
                } else {
                    long rawDur = item.durationSeconds;
                    if (rawDur <= 0 && rec != null && rec.get("duration") instanceof Number) {
                        rawDur = ((Number) rec.get("duration")).longValue();
                    }
                    if (rawDur <= 0) {
                        rawDur = item.size > 0 ? Math.max(300L, Math.min(10800L, item.size / 120000L)) : 2700L;
                    }
                    long realDur = rawDur * AppConfig.ENCODED_SPEED_MULTIPLIER;
                    long rawWatched = (rec != null && rec.get("watched") instanceof Number)
                            ? ((Number) rec.get("watched")).longValue() : 0L;
                    long realWatched = Math.min(realDur, rawWatched * AppConfig.ENCODED_SPEED_MULTIPLIER);
                    folderBacklogSec += Math.max(0L, realDur - realWatched);
                }
            }
        }

        Set<String> seenKeys = new HashSet<>();
        List<DriveItem> uniqueChildren = new ArrayList<>();
        for (DriveItem item : children) {
            String key = (item.itemType != null ? item.itemType : "file") + "::" + (item.name != null ? item.name.trim().toLowerCase() : "");
            if (seenKeys.add(key)) {
                uniqueChildren.add(item);
            }
        }
        children = uniqueChildren;

        Collections.sort(children, (a, b) -> {
            int ta = "folder".equals(a.itemType) ? 0 : 1;
            int tb = "folder".equals(b.itemType) ? 0 : 1;
            if (ta != tb) return Integer.compare(ta, tb);
            return a.name.compareToIgnoreCase(b.name);
        });

        if (videosInFolder > 0) {
            String blStr = folderBacklogSec < 60
                    ? "0m backlog"
                    : DriveApiClient.formatDuration(folderBacklogSec) + " backlog (" + DriveApiClient.formatDuration(folderBacklogSec / 2) + " at 2×)";
            folderStatsText.setText(doneInFolder + " / " + videosInFolder + " completed · " + blStr);
            BacklogAlarmHelper.Tier fTier = BacklogAlarmHelper.resolveTier(folderBacklogSec, true);
            BacklogAlarmHelper.applyToCard(folderStatsCard, folderAlarmBadge, folderStatsText, null, fTier);
        } else {
            folderStatsText.setText(children.size() + " items");
            folderStatsText.setTextColor(getResources().getColor(R.color.text_muted));
            folderAlarmBadge.setVisibility(View.GONE);
            folderStatsCard.setBackgroundColor(getResources().getColor(R.color.surface_card));
        }
        emptyText.setVisibility(children.isEmpty() ? View.VISIBLE : View.GONE);
        recyclerView.setAdapter(new ItemAdapter(children));
    }

    private void toggleVideoCompleted(DriveItem item) {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null || item.driveFileId == null) return;
        Map<String, Object> prev = progressMap.get(item.driveFileId);
        boolean nextDone = !(prev != null && Boolean.TRUE.equals(prev.get("completed")));
        long rawDur = item.durationSeconds > 0 ? item.durationSeconds : 2700L;

        Map<String, Object> nextRec = new HashMap<>();
        nextRec.put("watched", nextDone ? rawDur : 0L);
        nextRec.put("duration", rawDur);
        nextRec.put("completed", nextDone);
        nextRec.put("updatedAt", System.currentTimeMillis());

        progressMap.put(item.driveFileId, nextRec);
        renderCurrentFolder();

        Map<String, Object> update = new HashMap<>();
        update.put("videoProgress." + item.driveFileId, nextRec);
        update.put("updatedAt", FieldValue.serverTimestamp());
        mDb.collection("users").document(user.getUid()).update(update)
                .addOnSuccessListener(unused -> Toast.makeText(this, nextDone ? "Marked completed" : "Marked incomplete", Toast.LENGTH_SHORT).show())
                .addOnFailureListener(e -> Toast.makeText(this, "Sync failed: " + e.getMessage(), Toast.LENGTH_SHORT).show());
    }

    private void openPdfFile(DriveItem item) {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        Toast.makeText(this, "Opening PDF…", Toast.LENGTH_SHORT).show();
        user.getIdToken(false).addOnSuccessListener(tokenRes -> executor.execute(() -> {
            try {
                String url = DriveApiClient.requestSignedUrl(tokenRes.getToken(), item.driveFileId, course, "download");
                runOnUiThread(() -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))));
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "PDF failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }));
    }

    class ItemAdapter extends RecyclerView.Adapter<ItemAdapter.ViewHolder> {
        private final List<DriveItem> items;

        ItemAdapter(List<DriveItem> items) {
            this.items = items;
        }

        @NonNull
        @Override
        public ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View v = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_folder_card, parent, false);
            return new ViewHolder(v);
        }

        @Override
        public void onBindViewHolder(@NonNull ViewHolder h, int position) {
            DriveItem item = items.get(position);
            boolean isFolder = "folder".equals(item.itemType);
            boolean isVideo = !isFolder && DriveApiClient.isVideoItem(item.name, item.mimeType, item.resourceType);
            boolean isPdf = !isFolder && DriveApiClient.isPdfItem(item.name, item.mimeType, item.resourceType);

            h.title.setText(item.name);
            if (isFolder) {
                h.badge.setText("DIR");
                h.subtitle.setText("Open folder");
                h.markBtn.setVisibility(View.GONE);
            } else if (isVideo) {
                h.badge.setText("VID");
                Map<String, Object> rec = progressMap.get(item.driveFileId);
                boolean done = rec != null && Boolean.TRUE.equals(rec.get("completed"));
                long rawWatched = (rec != null && rec.get("watched") instanceof Number)
                        ? ((Number) rec.get("watched")).longValue() : 0L;
                long realDur = item.durationSeconds * AppConfig.ENCODED_SPEED_MULTIPLIER;
                if (done) {
                    h.subtitle.setText("Completed" + (realDur > 0 ? " · " + DriveApiClient.formatDuration(realDur) : ""));
                } else if (rawWatched > 0) {
                    h.subtitle.setText("Watched " + DriveApiClient.formatDuration(rawWatched * AppConfig.ENCODED_SPEED_MULTIPLIER)
                            + (realDur > 0 ? " / " + DriveApiClient.formatDuration(realDur) : ""));
                } else {
                    h.subtitle.setText(realDur > 0 ? "Lecture · " + DriveApiClient.formatDuration(realDur) : "Lecture video");
                }
                h.markBtn.setVisibility(View.VISIBLE);
                h.markBtn.setText(done ? "✓ Done" : "Mark done");
                h.markBtn.setOnClickListener(v -> toggleVideoCompleted(item));
            } else if (isPdf) {
                h.badge.setText("PDF");
                h.subtitle.setText("Notes / PDF");
                h.markBtn.setVisibility(View.GONE);
            } else {
                h.badge.setText("FILE");
                h.subtitle.setText("Open file");
                h.markBtn.setVisibility(View.GONE);
            }

            h.itemView.setOnClickListener(v -> {
                if (isFolder) {
                    folderStack.push(item);
                    renderCurrentFolder();
                } else if (isVideo) {
                    Intent intent = new Intent(CourseBrowserActivity.this, VideoPlayerActivity.class);
                    intent.putExtra("file_id", item.driveFileId);
                    intent.putExtra("file_name", item.name);
                    intent.putExtra("course", course);
                    intent.putExtra("duration_seconds", item.durationSeconds);
                    startActivity(intent);
                } else {
                    openPdfFile(item);
                }
            });
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        class ViewHolder extends RecyclerView.ViewHolder {
            TextView badge, title, subtitle;
            Button markBtn;

            ViewHolder(View itemView) {
                super(itemView);
                badge = itemView.findViewById(R.id.itemBadge);
                title = itemView.findViewById(R.id.folderTitle);
                subtitle = itemView.findViewById(R.id.folderSubtitle);
                markBtn = itemView.findViewById(R.id.markCompleteBtn);
            }
        }
    }
}
