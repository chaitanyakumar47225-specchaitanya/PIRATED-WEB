package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import com.google.firebase.auth.FirebaseAuth;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.R;

public class DashboardActivity extends AppCompatActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_dashboard);

        TextView welcomeText = findViewById(R.id.welcomeText);
        String name = getIntent().getStringExtra("user_name");
        welcomeText.setText("Welcome, " + (name != null ? name : "Student"));

        Button class11Btn = findViewById(R.id.class11Button);
        Button class12Btn = findViewById(R.id.class12Button);
        Button testsBtn = findViewById(R.id.testsButton);
        Button accountBtn = findViewById(R.id.accountButton);
        Button logoutBtn = findViewById(R.id.logoutButton);

        class11Btn.setOnClickListener(v -> {
            Intent intent = new Intent(this, CourseBrowserActivity.class);
            intent.putExtra("course", "11_pcm");
            intent.putExtra("folder_id", AppConfig.DRIVE_CLASS_11_FOLDER_ID);
            startActivity(intent);
        });

        class12Btn.setOnClickListener(v -> {
            Intent intent = new Intent(this, CourseBrowserActivity.class);
            intent.putExtra("course", "12_pcm");
            intent.putExtra("folder_id", AppConfig.DRIVE_CLASS_12_FOLDER_ID);
            startActivity(intent);
        });

        testsBtn.setOnClickListener(v -> startActivity(new Intent(this, TestsActivity.class)));
        accountBtn.setOnClickListener(v -> startActivity(new Intent(this, AccountActivity.class)));

        logoutBtn.setOnClickListener(v -> {
            FirebaseAuth.getInstance().signOut();
            startActivity(new Intent(this, LoginActivity.class));
            finish();
        });
    }
}
