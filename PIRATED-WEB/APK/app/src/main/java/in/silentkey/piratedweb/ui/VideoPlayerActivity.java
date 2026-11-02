package in.silentkey.piratedweb.ui;

import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.media3.common.MediaItem;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import in.silentkey.piratedweb.R;

public class VideoPlayerActivity extends AppCompatActivity {

    private ExoPlayer player;
    private PlayerView playerView;
    private float currentSpeed = 1.0f;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_video_player);

        String subject = getIntent().getStringExtra("subject_name");
        TextView subjectText = findViewById(R.id.videoTitleText);
        subjectText.setText(subject != null ? subject : "Lecture Stream");

        playerView = findViewById(R.id.playerView);
        player = new ExoPlayer.Builder(this).build();
        playerView.setPlayer(player);

        // Control buttons
        Button speedBtn = findViewById(R.id.speedButton);
        Button back10Btn = findViewById(R.id.back10Button);
        Button forward10Btn = findViewById(R.id.forward10Button);

        speedBtn.setOnClickListener(v -> {
            if (currentSpeed == 1.0f) currentSpeed = 1.25f;
            else if (currentSpeed == 1.25f) currentSpeed = 1.5f;
            else if (currentSpeed == 1.5f) currentSpeed = 0.75f;
            else currentSpeed = 1.0f;

            player.setPlaybackSpeed(currentSpeed);
            speedBtn.setText(currentSpeed + "x");
        });

        back10Btn.setOnClickListener(v -> {
            if (player != null) player.seekTo(Math.max(0, player.getCurrentPosition() - 10000));
        });

        forward10Btn.setOnClickListener(v -> {
            if (player != null) player.seekTo(player.getCurrentPosition() + 10000);
        });
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (player != null) {
            player.pause();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (player != null) {
            player.release();
            player = null;
        }
    }
}
