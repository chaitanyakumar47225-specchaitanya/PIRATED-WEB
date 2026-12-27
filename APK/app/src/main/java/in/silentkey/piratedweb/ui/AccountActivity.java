package in.silentkey.piratedweb.ui;

import android.os.Bundle;
import android.view.WindowManager;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import com.google.firebase.auth.FirebaseAuth;
import com.google.firebase.auth.FirebaseUser;
import com.google.firebase.firestore.FieldValue;
import com.google.firebase.firestore.FirebaseFirestore;

import java.util.HashMap;
import java.util.Map;

import in.silentkey.piratedweb.R;

public class AccountActivity extends AppCompatActivity {

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_account);
        setTitle("Account");

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        TextView headerName = findViewById(R.id.accountHeaderName);
        TextView metaText = findViewById(R.id.accountMetaText);
        EditText nameInput = findViewById(R.id.accountNameInput);
        Button saveNameBtn = findViewById(R.id.saveNameBtn);
        LinearLayout referralCard = findViewById(R.id.referralCodeCard);
        TextView referralCodeText = findViewById(R.id.referralCodeText);

        String name = getIntent().getStringExtra("user_name");
        String login = getIntent().getStringExtra("user_login");
        String role = getIntent().getStringExtra("user_role");

        headerName.setText(name != null && !name.isEmpty() ? name : "User");
        metaText.setText((login != null ? login : "") + " · " + ("admin".equals(role) ? "Administrator" : "Student"));
        nameInput.setText(name != null ? name : "");

        FirebaseUser user = mAuth.getCurrentUser();
        if (user != null) {
            mDb.collection("users").document(user.getUid())
                    .collection("private").document("referral")
                    .get()
                    .addOnSuccessListener(doc -> {
                        if (doc.exists()) {
                            String code = doc.getString("code");
                            Boolean used = doc.getBoolean("used");
                            if (code != null && !code.isEmpty()) {
                                referralCard.setVisibility(View.VISIBLE);
                                referralCodeText.setText(Boolean.TRUE.equals(used) ? "USED" : code);
                            }
                        }
                    });
        }

        saveNameBtn.setOnClickListener(v -> {
            if (user == null) return;
            String updated = nameInput.getText().toString().trim();
            if (updated.length() < 2) {
                Toast.makeText(this, "Name must be at least 2 characters.", Toast.LENGTH_SHORT).show();
                return;
            }
            Map<String, Object> patch = new HashMap<>();
            patch.put("name", updated);
            patch.put("updatedAt", FieldValue.serverTimestamp());
            mDb.collection("users").document(user.getUid()).update(patch)
                    .addOnSuccessListener(unused -> {
                        headerName.setText(updated);
                        Toast.makeText(this, "Name updated.", Toast.LENGTH_SHORT).show();
                    })
                    .addOnFailureListener(e -> Toast.makeText(this, "Update failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
        });
    }
}
