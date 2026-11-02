package in.silentkey.piratedweb.ui;

import android.content.Intent;
import android.os.Bundle;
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

import in.silentkey.piratedweb.AppConfig;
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
            checkProfileAndProceed(currentUser);
        }

        mLoginButton.setOnClickListener(v -> performLogin());
    }

    private void performLogin() {
        String loginId = mLoginIdInput.getText().toString().trim().toLowerCase();
        String password = mPasswordInput.getText().toString();

        if (loginId.isEmpty() || password.isEmpty()) {
            Toast.makeText(this, "Enter both Login ID and Password", Toast.LENGTH_SHORT).show();
            return;
        }

        String email = loginId + "@" + AppConfig.AUTH_EMAIL_DOMAIN;

        setBusy(true);
        mAuth.signInWithEmailAndPassword(email, password)
                .addOnSuccessListener(authResult -> {
                    FirebaseUser user = authResult.getUser();
                    if (user != null) {
                        checkProfileAndProceed(user);
                    }
                })
                .addOnFailureListener(e -> {
                    setBusy(false);
                    mStatusText.setText("Login failed: " + e.getMessage());
                    Toast.makeText(LoginActivity.this, "Incorrect Login ID or password", Toast.LENGTH_LONG).show();
                });
    }

    private void checkProfileAndProceed(FirebaseUser user) {
        mDb.collection("users").doc(user.getUid()).get()
                .addOnSuccessListener(doc -> {
                    setBusy(false);
                    if (!doc.exists()) {
                        mAuth.signOut();
                        mStatusText.setText("No Firestore profile exists for this account.");
                        return;
                    }
                    String role = doc.getString("role");
                    String course = doc.getString("course");
                    String name = doc.getString("name");

                    Intent intent = new Intent(LoginActivity.this, DashboardActivity.class);
                    intent.putExtra("user_name", name);
                    intent.putExtra("user_role", role);
                    intent.putExtra("user_course", course);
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
