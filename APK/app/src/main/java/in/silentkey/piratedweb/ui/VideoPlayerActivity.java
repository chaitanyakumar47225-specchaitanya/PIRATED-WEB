package in.silentkey.piratedweb.ui;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.firestore.FieldValue;
import com.google.firebase.firestore.FirebaseFirestore;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.DriveApiClient;
import in.silentkey.piratedweb.R;

public class VideoPlayerActivity extends AppCompatActivity {

    private static final float[] UI_SPEEDS = new float[]{0.75f, 1.0f, 1.25f, 1.5f, 2.0f};

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private ExoPlayer player;
    private PlayerView playerView;
    private TextView statusText;
    private LinearLayout completePromptBar;
    private Button speedBtn;

    private String fileId;
    private String fileName;
    private String course;
    private long knownRawDuration;
    private int speedIndex = 1; // Default UI 1.0x => actual 0.5x
    private boolean isCompleted = false;
    private long resumeRawSeconds = 0;

    private final Runnable progressSaver = new Runnable() {
        @Override
        public void run() {
            if (player != null && player.isPlaying()) {
                saveProgress(false);
                checkCompletionPrompt();
            }
            handler.postDelayed(this, 15000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_video_player);

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        fileId = getIntent().getStringExtra("file_id");
        fileName = getIntent().getStringExtra("file_name");
        course = getIntent().getStringExtra("course");
        knownRawDuration = getIntent().getLongExtra("duration_seconds", 0L);

        TextView titleText = findViewById(R.id.videoTitleText);
        titleText.setText(fileName != null ? fileName : "Lecture Stream");
        statusText = findViewById(R.id.playerStatusText);
        completePromptBar = findViewById(R.id.completePromptBar);
        speedBtn = findViewById(R.id.speedButton);
        playerView = findViewById(R.id.playerView);

        player = new ExoPlayer.Builder(this).build();
        playerView.setPlayer(player);
        applyUiSpeed();

        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) {
                    applyUiSpeed();
                    statusText.setText("Streaming · UI " + formatSpeed(UI_SPEEDS[speedIndex]));
                    if (resumeRawSeconds > 5 && player.getCurrentPosition() < 2000) {
                        player.seekTo(resumeRawSeconds * 1000L);
                        resumeRawSeconds = 0;
                    }
                } else if (state == Player.STATE_ENDED) {
                    saveProgress(false);
                    if (!isCompleted) completePromptBar.setVisibility(View.VISIBLE);
                }
            }
        });

        findViewById(R.id.playerBackButton).setOnClickListener(v -> finish());
        findViewById(R.id.playerMarkCompleteBtn).setOnClickListener(v -> {
            isCompleted = true;
            completePromptBar.setVisibility(View.GONE);
            saveProgress(true);
            Toast.makeText(this, "Marked lecture as completed!", Toast.LENGTH_SHORT).show();
        });

        speedBtn.setOnClickListener(v -> {
            speedIndex = (speedIndex + 1) % UI_SPEEDS.length;
            applyUiSpeed();
        });

        // +/-10 real lecture seconds = +/-5 raw seconds at 0.5x playback
        findViewById(R.id.back10Button).setOnClickListener(v -> {
            if (player != null) player.seekTo(Math.max(0L, player.getCurrentPosition() - 5000L));
        });

        findViewById(R.id.forward10Button).setOnClickListener(v -> {
            if (player != null) player.seekTo(player.getCurrentPosition() + 5000L);
        });

        loadSavedProgressAndStartStream();
        handler.postDelayed(progressSaver, 15000);
    }

    private String formatSpeed(float uiSpeed) {
        return uiSpeed == Math.floor(uiSpeed) ? ((int) uiSpeed) + "×" : uiSpeed + "×";
    }

    private void applyUiSpeed() {
        float uiSpeed = UI_SPEEDS[speedIndex];
        float actualSpeed = uiSpeed * AppConfig.ACTUAL_SPEED_FACTOR;
        if (player != null) player.setPlaybackSpeed(actualSpeed);
        if (speedBtn != null) speedBtn.setText(formatSpeed(uiSpeed));
    }

    @SuppressWarnings("unchecked")
    private void loadSavedProgressAndStartStream() {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null || fileId == null) {
            statusText.setText("Missing lecture ID.");
            return;
        }
        mDb.collection("users").document(user.getUid()).get().addOnSuccessListener(snap -> {
            Map<String, Object> raw = (Map<String, Object>) snap.get("videoProgress");
            if (raw != null && raw.get(fileId) instanceof Map) {
                Map<String, Object> rec = (Map<String, Object>) raw.get(fileId);
                isCompleted = Boolean.TRUE.equals(rec.get("completed"));
                if (!isCompleted && rec.get("watched") instanceof Number) {
                    resumeRawSeconds = ((Number) rec.get("watched")).longValue();
                }
            }
            fetchTicketAndPlay(user);
        }).addOnFailureListener(e -> fetchTicketAndPlay(user));
    }

    private void fetchTicketAndPlay(FirebaseUser user) {
        statusText.setText("Connecting to Cloudflare stream…");
        user.getIdToken(false).addOnSuccessListener(tokenRes -> executor.execute(() -> {
            try {
                String streamUrl = DriveApiClient.requestSignedUrl(tokenRes.getToken(), fileId, course, "inline");
                runOnUiThread(() -> {
                    if (player == null) return;
                    player.setMediaItem(MediaItem.fromUri(streamUrl));
                    player.prepare();
                    applyUiSpeed();
                    player.play();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    statusText.setText("Stream error: " + e.getMessage());
                    Toast.makeText(this, "Could not start stream: " + e.getMessage(), Toast.LENGTH_LONG).show();
                });
            }
        }));
    }

    private void checkCompletionPrompt() {
        if (player == null || isCompleted) return;
        long dur = player.getDuration();
        long pos = player.getCurrentPosition();
        if (dur > 0 && ((double) pos / (double) dur) >= 0.90) {
            completePromptBar.setVisibility(View.VISIBLE);
        }
    }

    private void saveProgress(boolean forceComplete) {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null || fileId == null || player == null) return;
        long rawDur = player.getDuration() > 0 ? (player.getDuration() / 1000L) : knownRawDuration;
        long rawPos = Math.max(0L, player.getCurrentPosition() / 1000L);
        if (forceComplete) isCompleted = true;

        Map<String, Object> rec = new HashMap<>();
        rec.put("watched", isCompleted && rawDur > 0 ? rawDur : rawPos);
        rec.put("duration", rawDur);
        rec.put("completed", isCompleted);
        rec.put("updatedAt", System.currentTimeMillis());

        Map<String, Object> update = new HashMap<>();
        update.put("videoProgress." + fileId, rec);
        update.put("updatedAt", FieldValue.serverTimestamp());
        mDb.collection("users").document(user.getUid()).update(update);
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (player != null) {
            saveProgress(false);
            player.pause();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        handler.removeCallbacks(progressSaver);
        executor.shutdownNow();
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
