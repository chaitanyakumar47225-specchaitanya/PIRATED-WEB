package in.silentkey.piratedweb.ui;

import android.content.pm.ActivityInfo;
import android.os.Bundle;
import java.util.Random;
import android.widget.FrameLayout;
import android.view.ViewGroup;
import android.view.Gravity;
import android.graphics.Color;
import android.view.WindowManager;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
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

    private static final float[] UI_SPEEDS = new float[]{0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f, 2.3f};

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private ExoPlayer player;
    private PlayerView playerView;
    private TextView statusText;
    private LinearLayout completePromptBar;
    private Button speedBtn, retryBtn;

    private String fileId;
    private String fileName;
    private String course;
    private long knownRawDuration;
    private int speedIndex = 1; // Default UI 1.0x => actual 0.5x
    private boolean isCompleted = false;
    private boolean isLandscape = false;
    private long resumeRawSeconds = 0;
    private int streamRetryCount = 0;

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

    private TextView watermarkOverlay;
    private final Random watermarkRng = new Random();
    private final Runnable watermarkMover = new Runnable() {
        @Override
        public void run() {
            if (watermarkOverlay != null) {
                ViewGroup parent = (ViewGroup) watermarkOverlay.getParent();
                if (parent != null && parent.getWidth() > 0 && parent.getHeight() > 0) {
                    int maxX = Math.max(1, parent.getWidth() - watermarkOverlay.getWidth() - 48);
                    int maxY = Math.max(1, parent.getHeight() - watermarkOverlay.getHeight() - 96);
                    float nextX = 24 + watermarkRng.nextInt(maxX);
                    float nextY = 48 + watermarkRng.nextInt(maxY);
                    watermarkOverlay.animate().x(nextX).y(nextY).setDuration(450).start();
                }
            }
            handler.postDelayed(this, 12000);
        }
    };

    private void attachMovingWatermark() {
        ViewGroup decor = findViewById(android.R.id.content);
        if (decor == null) return;
        FirebaseUser u = mAuth != null ? mAuth.getCurrentUser() : null;
        String email = (u != null && u.getEmail() != null) ? u.getEmail() : "";
        String lid = email.contains("@") ? email.substring(0, email.indexOf('@')) : "STUDENT";
        watermarkOverlay = new TextView(this);
        watermarkOverlay.setText(lid + " · " + AppConfig.APP_NAME);
        watermarkOverlay.setTextColor(Color.argb(92, 248, 250, 252));
        watermarkOverlay.setBackgroundColor(Color.argb(46, 2, 6, 23));
        watermarkOverlay.setTextSize(12f);
        watermarkOverlay.setPadding(16, 6, 16, 6);
        watermarkOverlay.setClickable(false);
        watermarkOverlay.setFocusable(false);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.START
        );
        lp.leftMargin = 32;
        lp.topMargin = 64;
        decor.addView(watermarkOverlay, lp);
        handler.postDelayed(watermarkMover, 1500);
    }

    private final Runnable clockUpdater = new Runnable() {
        @Override
        public void run() {
            if (player != null && player.getPlaybackState() == Player.STATE_READY) {
                updateCalibratedStatus();
            }
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_video_player);

        mAuth = FirebaseAuth.getInstance();
        attachMovingWatermark();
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
        retryBtn = findViewById(R.id.playerRetryButton);
        playerView = findViewById(R.id.playerView);

        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent(DriveApiClient.USER_AGENT)
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(25000)
                .setReadTimeoutMs(30000);

        player = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(httpFactory))
                .build();
        playerView.setPlayer(player);
        applyUiSpeed();

        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_BUFFERING) {
                    statusText.setText("Buffering stream…");
                } else if (state == Player.STATE_READY) {
                    retryBtn.setVisibility(View.GONE);
                    applyUiSpeed();
                    updateCalibratedStatus();
                    if (resumeRawSeconds > 5 && player.getCurrentPosition() < 2000) {
                        player.seekTo(resumeRawSeconds * 1000L);
                        resumeRawSeconds = 0;
                    }
                } else if (state == Player.STATE_ENDED) {
                    saveProgress(false);
                    if (!isCompleted) completePromptBar.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                if (streamRetryCount < 1) {
                    streamRetryCount++;
                    statusText.setText("Reconnecting stream…");
                    FirebaseUser u = mAuth.getCurrentUser();
                    if (u != null) fetchTicketAndPlay(u);
                } else {
                    statusText.setText("Playback error: " + error.getMessage());
                    retryBtn.setVisibility(View.VISIBLE);
                }
            }
        });

        findViewById(R.id.playerBackButton).setOnClickListener(v -> finish());
        findViewById(R.id.playerRotateButton).setOnClickListener(v -> {
            isLandscape = !isLandscape;
            setRequestedOrientation(isLandscape
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        });
        retryBtn.setOnClickListener(v -> {
            retryBtn.setVisibility(View.GONE);
            streamRetryCount = 0;
            FirebaseUser u = mAuth.getCurrentUser();
            if (u != null) fetchTicketAndPlay(u);
        });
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
        handler.postDelayed(clockUpdater, 1000);
    }

    private String formatSpeed(float uiSpeed) {
        return uiSpeed == Math.floor(uiSpeed) ? ((int) uiSpeed) + "×" : uiSpeed + "×";
    }

    private void applyUiSpeed() {
        float uiSpeed = UI_SPEEDS[speedIndex];
        float actualSpeed = uiSpeed * AppConfig.ACTUAL_SPEED_FACTOR;
        if (player != null) player.setPlaybackSpeed(actualSpeed);
        if (speedBtn != null) speedBtn.setText(formatSpeed(uiSpeed));
        if (player != null && player.getPlaybackState() == Player.STATE_READY) {
            updateCalibratedStatus();
        }
    }

    private String formatClock(long totalSeconds) {
        long s = Math.max(0L, totalSeconds);
        long h = s / 3600L;
        long m = (s % 3600L) / 60L;
        long sec = s % 60L;
        if (h > 0) {
            return String.format("%d:%02d:%02d", h, m, sec);
        }
        return String.format("%d:%02d", m, sec);
    }

    private void updateCalibratedStatus() {
        if (player == null || statusText == null) return;
        long rawCurSec = Math.max(0L, player.getCurrentPosition() / 1000L);
        long rawDurSec = player.getDuration() > 0 ? (player.getDuration() / 1000L) : knownRawDuration;
        long realCurSec = rawCurSec * AppConfig.ENCODED_SPEED_MULTIPLIER;
        long realDurSec = rawDurSec * AppConfig.ENCODED_SPEED_MULTIPLIER;
        String timeStr = realDurSec > 0
                ? (formatClock(realCurSec) + " / " + formatClock(realDurSec))
                : formatClock(realCurSec);
        statusText.setText((player.isPlaying() ? "Playing" : "Paused") + " · " + formatSpeed(UI_SPEEDS[speedIndex]) + " · " + timeStr);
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
        user.getIdToken(false)
                .addOnSuccessListener(tokenRes -> startStreamWithToken(tokenRes.getToken()))
                .addOnFailureListener(e -> startStreamWithToken(""));
    }

    private void startStreamWithToken(String token) {
        executor.execute(() -> {
            try {
                String streamUrl = DriveApiClient.requestSignedUrl(token, fileId, course, "inline");
                runOnUiThread(() -> {
                    if (player == null) return;
                    MediaItem.Builder itemBuilder = new MediaItem.Builder().setUri(streamUrl);
                    String lower = fileName != null ? fileName.toLowerCase() : "";
                    if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) {
                        itemBuilder.setMimeType(MimeTypes.VIDEO_MP4);
                    } else if (lower.endsWith(".webm")) {
                        itemBuilder.setMimeType(MimeTypes.VIDEO_WEBM);
                    } else if (lower.endsWith(".mkv")) {
                        itemBuilder.setMimeType(MimeTypes.VIDEO_MATROSKA);
                    }
                    player.setMediaItem(itemBuilder.build());
                    player.prepare();
                    applyUiSpeed();
                    player.play();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    statusText.setText("Stream error: " + e.getMessage());
                    retryBtn.setVisibility(View.VISIBLE);
                    Toast.makeText(this, "Could not start stream: " + e.getMessage(), Toast.LENGTH_LONG).show();
                });
            }
        });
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

        Map<String, Object> lw = new HashMap<>();
        lw.put("fileId", fileId);
        lw.put("title", fileName != null ? fileName : "Lecture");
        lw.put("course", course != null ? course : "11_pcm");
        lw.put("time", isCompleted && rawDur > 0 ? rawDur : rawPos);
        lw.put("duration", rawDur);
        lw.put("updatedAt", System.currentTimeMillis());

        Map<String, Object> update = new HashMap<>();
        update.put("videoProgress." + fileId, rec);
        update.put("lastWatched", lw);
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
        handler.removeCallbacks(clockUpdater);
        handler.removeCallbacks(watermarkMover);
        executor.shutdownNow();
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
