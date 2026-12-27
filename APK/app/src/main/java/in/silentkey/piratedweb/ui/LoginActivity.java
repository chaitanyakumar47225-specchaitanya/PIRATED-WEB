package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.firestore.FirebaseFirestore;

import java.util.ArrayList;
import java.util.List;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.AppUpdateChecker;
import in.silentkey.piratedweb.R;

public class LoginActivity extends AppCompatActivity {

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private EditText mLoginIdInput, mPasswordInput;
    private Button mLoginButton;
    private ProgressBar mProgressBar;
    private TextView mStatusText;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_login);

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        mLoginIdInput = findViewById(R.id.loginIdInput);
        mPasswordInput = findViewById(R.id.passwordInput);
        mLoginButton = findViewById(R.id.loginButton);
        mProgressBar = findViewById(R.id.progressBar);
        mStatusText = findViewById(R.id.statusText);

        FirebaseUser currentUser = mAuth.getCurrentUser();
        if (currentUser != null) {
            setBusy(true);
            checkProfileAndProceed(currentUser);
        }

        mLoginButton.setOnClickListener(v -> performLogin());
        AppUpdateChecker.checkForUpdates(this, false);
    }

    private void performLogin() {
        String loginId = mLoginIdInput.getText().toString().trim().toLowerCase();
        String password = mPasswordInput.getText().toString();

        if (loginId.isEmpty() || password.isEmpty()) {
            Toast.makeText(this, "Enter both Login ID and Password", Toast.LENGTH_SHORT).show();
            return;
        }

        String email = loginId.contains("@") ? loginId : (loginId + "@" + AppConfig.AUTH_EMAIL_DOMAIN);

        setBusy(true);
        mStatusText.setText("");
        mAuth.signInWithEmailAndPassword(email, password)
                .addOnSuccessListener(authResult -> {
                    FirebaseUser user = authResult.getUser();
                    if (user != null) {
                        checkProfileAndProceed(user);
                    } else {
                        setBusy(false);
                    }
                })
                .addOnFailureListener(e -> {
                    setBusy(false);
                    mStatusText.setText("Incorrect Login ID or password.");
                });
    }

    @SuppressWarnings("unchecked")
    private void checkProfileAndProceed(FirebaseUser user) {
        mDb.collection("users").document(user.getUid()).get()
                .addOnSuccessListener(doc -> {
                    setBusy(false);
                    if (!doc.exists()) {
                        mAuth.signOut();
                        mStatusText.setText("No profile found for this account.");
                        return;
                    }
                    Boolean active = doc.getBoolean("active");
                    Boolean suspended = doc.getBoolean("suspended");
                    if (Boolean.FALSE.equals(active) || Boolean.TRUE.equals(suspended)) {
                        mAuth.signOut();
                        mStatusText.setText("This account is suspended. Contact the administrator.");
                        return;
                    }

                    String role = doc.getString("role");
                    String primaryCourse = doc.getString("course");
                    String name = doc.getString("name");
                    String loginId = doc.getString("loginId");

                    ArrayList<String> courses = new ArrayList<>();
                    Object rawCourses = doc.get("courses");
                    if (rawCourses instanceof List) {
                        for (Object item : (List<?>) rawCourses) {
                            if (item != null && !String.valueOf(item).trim().isEmpty()) {
                                courses.add(String.valueOf(item).trim());
                            }
                        }
                    }
                    if (courses.isEmpty() && primaryCourse != null && !primaryCourse.trim().isEmpty()) {
                        courses.add(primaryCourse.trim());
                    }
                    if (courses.isEmpty()) {
                        courses.add("11_pcm");
                    }

                    Intent intent = new Intent(LoginActivity.this, DashboardActivity.class);
                    intent.putExtra("user_name", name != null ? name : loginId);
                    intent.putExtra("user_login", loginId != null ? loginId : "");
                    intent.putExtra("user_role", role != null ? role : "student");
                    intent.putStringArrayListExtra("user_courses", courses);
                    startActivity(intent);
                    finish();
                })
                .addOnFailureListener(e -> {
                    setBusy(false);
                    mStatusText.setText("Profile check failed: " + e.getMessage());
                });
    }

    private void setBusy(boolean busy) {
        mProgressBar.setVisibility(busy ? View.VISIBLE : View.GONE);
        mLoginButton.setEnabled(!busy);
    }
}
