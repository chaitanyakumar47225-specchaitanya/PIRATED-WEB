package in.silentkey.piratedweb.ui;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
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
import com.google.firebase.firestore.WriteBatch;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.DriveApiClient;
import in.silentkey.piratedweb.R;

public class AdminActivity extends AppCompatActivity {

    private static class UserRow {
        String uid;
        String loginId;
        String name;
        String role;
        String phone;
        String contactEmail;
        boolean suspended;
        String summaryCourses;
    }

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private ProgressBar progressBar;
    private RecyclerView recyclerView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_admin);
        setTitle("Admin Panel");

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        progressBar = findViewById(R.id.adminProgressBar);
        recyclerView = findViewById(R.id.adminUsersRecycler);
        recyclerView.setLayoutManager(new LinearLayoutManager(this));

        findViewById(R.id.openWebAdminBtn).setOnClickListener(v ->
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(AppConfig.SITE_ORIGIN + "/admin.html")))
        );
        findViewById(R.id.refreshAdminUsersBtn).setOnClickListener(v -> loadUsers());

        loadUsers();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
    }

    @SuppressWarnings("unchecked")
    private void loadUsers() {
        progressBar.setVisibility(View.VISIBLE);
        mDb.collection("users").get().addOnSuccessListener(snap -> {
            progressBar.setVisibility(View.GONE);
            List<UserRow> rows = new ArrayList<>();
            for (DocumentSnapshot d : snap.getDocuments()) {
                UserRow r = new UserRow();
                r.uid = d.getId();
                r.loginId = d.getString("loginId") != null ? d.getString("loginId") : r.uid;
                r.name = d.getString("name") != null ? d.getString("name") : "Unnamed";
                r.role = d.getString("role") != null ? d.getString("role") : "student";
                r.phone = d.getString("phone") != null ? d.getString("phone") : "";
                r.contactEmail = d.getString("contactEmail") != null ? d.getString("contactEmail") : "";
                r.suspended = Boolean.TRUE.equals(d.getBoolean("suspended")) || Boolean.FALSE.equals(d.getBoolean("active"));

                Object rawCourses = d.get("courses");
                Map<String, Object> payMap = (Map<String, Object>) d.get("coursePayments");
                List<String> tags = new ArrayList<>();
                if (rawCourses instanceof List && !((List<?>) rawCourses).isEmpty()) {
                    for (Object c : (List<?>) rawCourses) {
                        String cid = String.valueOf(c);
                        boolean paid = false;
                        String amt = "";
                        if (payMap != null && payMap.get(cid) instanceof Map) {
                            Map<String, Object> pm = (Map<String, Object>) payMap.get(cid);
                            paid = Boolean.TRUE.equals(pm.get("paid"));
                            if (pm.get("amount") != null) amt = String.valueOf(pm.get("amount"));
                        }
                        tags.add(cid + (paid ? (amt.isEmpty() ? " (Paid)" : " (Paid ₹" + amt + ")") : " (Unpaid)"));
                    }
                } else {
                    String single = d.getString("course");
                    if (single != null) tags.add(single);
                }
                r.summaryCourses = TextUtils.join(" · ", tags);
                rows.add(r);
            }
            recyclerView.setAdapter(new UserAdapter(rows));
        }).addOnFailureListener(e -> {
            progressBar.setVisibility(View.GONE);
            Toast.makeText(this, "Could not load users: " + e.getMessage(), Toast.LENGTH_LONG).show();
        });
    }

    private void callAdminAction(String action, JSONObject payload, String successMsg) {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        user.getIdToken(true).addOnSuccessListener(res -> executor.execute(() -> {
            try {
                payload.put("action", action);
                DriveApiClient.postJson("/admin/users", res.getToken(), payload);
                runOnUiThread(() -> {
                    Toast.makeText(this, successMsg, Toast.LENGTH_SHORT).show();
                    loadUsers();
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "Error: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }));
    }

    private void issueReferralCode(UserRow target) {
        FirebaseUser admin = mAuth.getCurrentUser();
        if (admin == null) return;
        String chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        SecureRandom rng = new SecureRandom();
        StringBuilder codeSb = new StringBuilder();
        for (int i = 0; i < 20; i++) codeSb.append(chars.charAt(rng.nextInt(chars.length())));
        String code = codeSb.toString();

        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(code.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format("%02x", b));
            String hash = hex.toString();

            WriteBatch batch = mDb.batch();
            Map<String, Object> priv = new HashMap<>();
            priv.put("code", code);
            priv.put("used", false);
            priv.put("issuedAt", FieldValue.serverTimestamp());
            priv.put("issuedBy", admin.getUid());
            batch.set(mDb.collection("users").document(target.uid).collection("private").document("referral"), priv);

            Map<String, Object> pub = new HashMap<>();
            pub.put("targetUid", target.uid);
            pub.put("active", true);
            pub.put("used", false);
            pub.put("createdAt", FieldValue.serverTimestamp());
            pub.put("createdBy", admin.getUid());
            batch.set(mDb.collection("referralCodes").document(hash), pub);

            batch.commit().addOnSuccessListener(unused -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Referral Code", code));
                new AlertDialog.Builder(this)
                        .setTitle("Referral code issued")
                        .setMessage("Copied to clipboard and now visible in the user's Account:\n\n" + code)
                        .setPositiveButton("OK", null)
                        .show();
            }).addOnFailureListener(e -> Toast.makeText(this, "Issue failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
        } catch (Exception e) {
            Toast.makeText(this, "Hash error: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    class UserAdapter extends RecyclerView.Adapter<UserAdapter.VH> {
        private final List<UserRow> items;
        private final String selfUid = mAuth.getCurrentUser() != null ? mAuth.getCurrentUser().getUid() : "";

        UserAdapter(List<UserRow> items) {
            this.items = items;
        }

        @NonNull
        @Override
        public VH onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            View v = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_admin_user, parent, false);
            return new VH(v);
        }

        @Override
        public void onBindViewHolder(@NonNull VH h, int position) {
            UserRow u = items.get(position);
            h.title.setText(u.name + " (" + u.loginId + ")");
            h.meta.setText((u.suspended ? "SUSPENDED · " : "ACTIVE · ") + u.role.toUpperCase()
                    + (u.summaryCourses.isEmpty() ? "" : " · " + u.summaryCourses));
            String contact = (u.phone.isEmpty() ? "" : "Phone: " + u.phone)
                    + (!u.phone.isEmpty() && !u.contactEmail.isEmpty() ? " · " : "")
                    + (u.contactEmail.isEmpty() ? "" : "Email: " + u.contactEmail);
            h.contact.setText(contact.isEmpty() ? "UID: " + u.uid : contact);

            boolean isSelf = u.uid.equals(selfUid);
            boolean isStudent = "student".equals(u.role);
            h.issueBtn.setVisibility(isStudent ? View.VISIBLE : View.GONE);
            h.suspendBtn.setVisibility(isSelf ? View.GONE : View.VISIBLE);
            h.deleteBtn.setVisibility(isSelf || !isStudent ? View.GONE : View.VISIBLE);
            h.suspendBtn.setText(u.suspended ? "Restore" : "Suspend");

            h.issueBtn.setOnClickListener(v -> issueReferralCode(u));
            h.suspendBtn.setOnClickListener(v -> {
                try {
                    JSONObject p = new JSONObject();
                    p.put("uid", u.uid);
                    p.put("suspended", !u.suspended);
                    callAdminAction("setSuspended", p, u.suspended ? "User restored." : "User suspended.");
                } catch (Exception ignored) {}
            });
            h.deleteBtn.setOnClickListener(v -> new AlertDialog.Builder(AdminActivity.this)
                    .setTitle("Remove user?")
                    .setMessage("Permanently delete " + u.loginId + "? This cannot be undone.")
                    .setPositiveButton("Remove", (d, w) -> {
                        try {
                            JSONObject p = new JSONObject();
                            p.put("uid", u.uid);
                            callAdminAction("delete", p, "User removed.");
                        } catch (Exception ignored) {}
                    })
                    .setNegativeButton("Cancel", null)
                    .show());
        }

        @Override
        public int getItemCount() {
            return items.size();
        }

        class VH extends RecyclerView.ViewHolder {
            TextView title, meta, contact;
            Button issueBtn, suspendBtn, deleteBtn;
            VH(View v) {
                super(v);
                title = v.findViewById(R.id.adminUserTitle);
                meta = v.findViewById(R.id.adminUserMeta);
                contact = v.findViewById(R.id.adminUserContact);
                issueBtn = v.findViewById(R.id.adminIssueCodeBtn);
                suspendBtn = v.findViewById(R.id.adminSuspendBtn);
                deleteBtn = v.findViewById(R.id.adminDeleteBtn);
            }
        }
    }
}
