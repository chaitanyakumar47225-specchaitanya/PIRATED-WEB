package in.silentkey.piratedweb.ui;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.WindowManager;
import android.text.InputType;
import android.text.TextUtils;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Spinner;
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
import com.google.firebase.firestore.SetOptions;
import com.google.firebase.firestore.WriteBatch;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import in.silentkey.piratedweb.AppConfig;
import in.silentkey.piratedweb.DriveApiClient;
import in.silentkey.piratedweb.R;

public class AdminActivity extends AppCompatActivity {

    private static class FolderOption {
        String id;
        String name;
        String courseKey;

        FolderOption(String id, String name, String courseKey) {
            this.id = id;
            this.name = name;
            this.courseKey = courseKey;
        }

        @NonNull
        @Override
        public String toString() {
            return name + " (" + courseKey + ")";
        }
    }

    private static class UserRow {
        String uid;
        String loginId;
        String name;
        String role;
        String phone;
        String contactEmail;
        boolean suspended;
        List<String> courses = new ArrayList<>();
        Map<String, Boolean> paidMap = new HashMap<>();
        Map<String, String> amountMap = new HashMap<>();
        String summaryCourses;
    }

    private FirebaseAuth mAuth;
    private FirebaseFirestore mDb;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private ProgressBar progressBar;
    private RecyclerView recyclerView;
    private View panelUsers, panelDrive, panelNotify, panelReferrals, panelSettings;
    private Button tabUsersBtn, tabDriveBtn, tabNotifyBtn, tabReferralsBtn, tabSettingsBtn;

    private Spinner driveFolderSpinner, notifyPrioritySpinner, notifyAudienceSpinner;
    private TextView driveSyncStatusText;
    private EditText notifyTitleInput, notifyMessageInput;
    private LinearLayout sentNotificationsList, referralsListContainer;
    private EditText settingsSupportEmailInput, settingsAvailabilityInput, settingsFeatureInfoInput, settingsTimetableInput;
    private CheckBox settingsMaintenanceCheck;
    private EditText settingsApkVersionCodeInput, settingsApkVersionNameInput, settingsApkUpdateMsgInput;
    private CheckBox settingsApkForceUpdateCheck;

    private final List<FolderOption> availableFolders = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        setContentView(R.layout.activity_admin);
        setTitle("Admin Panel");

        mAuth = FirebaseAuth.getInstance();
        mDb = FirebaseFirestore.getInstance();

        progressBar = findViewById(R.id.adminProgressBar);
        recyclerView = findViewById(R.id.adminUsersRecycler);
        recyclerView.setLayoutManager(new LinearLayoutManager(this));

        panelUsers = findViewById(R.id.panelUsers);
        panelDrive = findViewById(R.id.panelDrive);
        panelNotify = findViewById(R.id.panelNotify);
        panelReferrals = findViewById(R.id.panelReferrals);
        panelSettings = findViewById(R.id.panelSettings);

        tabUsersBtn = findViewById(R.id.tabUsersBtn);
        tabDriveBtn = findViewById(R.id.tabDriveBtn);
        tabNotifyBtn = findViewById(R.id.tabNotifyBtn);
        tabReferralsBtn = findViewById(R.id.tabReferralsBtn);
        tabSettingsBtn = findViewById(R.id.tabSettingsBtn);

        driveFolderSpinner = findViewById(R.id.driveFolderSpinner);
        driveSyncStatusText = findViewById(R.id.driveSyncStatusText);
        notifyTitleInput = findViewById(R.id.notifyTitleInput);
        notifyMessageInput = findViewById(R.id.notifyMessageInput);
        notifyPrioritySpinner = findViewById(R.id.notifyPrioritySpinner);
        notifyAudienceSpinner = findViewById(R.id.notifyAudienceSpinner);
        sentNotificationsList = findViewById(R.id.sentNotificationsList);
        referralsListContainer = findViewById(R.id.referralsListContainer);

        settingsSupportEmailInput = findViewById(R.id.settingsSupportEmailInput);
        settingsAvailabilityInput = findViewById(R.id.settingsAvailabilityInput);
        settingsFeatureInfoInput = findViewById(R.id.settingsFeatureInfoInput);
        settingsTimetableInput = findViewById(R.id.settingsTimetableInput);
        settingsMaintenanceCheck = findViewById(R.id.settingsMaintenanceCheck);
        settingsApkVersionCodeInput = findViewById(R.id.settingsApkVersionCodeInput);
        settingsApkVersionNameInput = findViewById(R.id.settingsApkVersionNameInput);
        settingsApkUpdateMsgInput = findViewById(R.id.settingsApkUpdateMsgInput);
        settingsApkForceUpdateCheck = findViewById(R.id.settingsApkForceUpdateCheck);

        // Default fallback courses until Drive root folders load
        availableFolders.add(new FolderOption("146Q9WQnlbVNlkG1yK37tGZdheABsgrvv", "Class 11 PCM", "11_pcm"));
        availableFolders.add(new FolderOption("1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx", "Class 12 PCM", "12_pcm"));
        bindDriveSpinner();

        ArrayAdapter<String> prioAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item,
                Arrays.asList("normal", "important", "urgent"));
        notifyPrioritySpinner.setAdapter(prioAdapter);

        ArrayAdapter<String> audAdapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item,
                Arrays.asList("all", "11_pcm", "12_pcm", "both"));
        notifyAudienceSpinner.setAdapter(audAdapter);

        tabUsersBtn.setOnClickListener(v -> showTab("users"));
        tabDriveBtn.setOnClickListener(v -> showTab("drive"));
        tabNotifyBtn.setOnClickListener(v -> showTab("notify"));
        tabReferralsBtn.setOnClickListener(v -> showTab("referrals"));
        tabSettingsBtn.setOnClickListener(v -> showTab("settings"));

        findViewById(R.id.createUserBtn).setOnClickListener(v -> openUserEditorDialog(null));
        findViewById(R.id.refreshAdminUsersBtn).setOnClickListener(v -> loadUsers());
        findViewById(R.id.refreshFoldersBtn).setOnClickListener(v -> loadRootFolders());
        findViewById(R.id.syncDriveBtn).setOnClickListener(v -> syncSelectedFolder());
        findViewById(R.id.publishNotifyBtn).setOnClickListener(v -> publishNotification());
        findViewById(R.id.refreshReferralsBtn).setOnClickListener(v -> loadReferrals());
        findViewById(R.id.saveSettingsBtn).setOnClickListener(v -> saveSettings());

        showTab("users");
        loadRootFolders();
        loadUsers();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
    }

    private void showTab(String tab) {
        panelUsers.setVisibility("users".equals(tab) ? View.VISIBLE : View.GONE);
        panelDrive.setVisibility("drive".equals(tab) ? View.VISIBLE : View.GONE);
        panelNotify.setVisibility("notify".equals(tab) ? View.VISIBLE : View.GONE);
        panelReferrals.setVisibility("referrals".equals(tab) ? View.VISIBLE : View.GONE);
        panelSettings.setVisibility("settings".equals(tab) ? View.VISIBLE : View.GONE);

        if ("notify".equals(tab)) loadNotifications();
        if ("referrals".equals(tab)) loadReferrals();
        if ("settings".equals(tab)) loadSettings();
    }

    private void bindDriveSpinner() {
        ArrayAdapter<FolderOption> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, availableFolders);
        driveFolderSpinner.setAdapter(adapter);
    }

    private void loadRootFolders() {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        user.getIdToken(false).addOnSuccessListener(res -> executor.execute(() -> {
            try {
                JSONObject json = DriveApiClient.getJson("/media/roots", res.getToken());
                JSONArray arr = json.optJSONArray("folders");
                if (arr != null && arr.length() > 0) {
                    List<FolderOption> fresh = new ArrayList<>();
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject f = arr.getJSONObject(i);
                        String courseId = f.optString("id", "");
                        String driveFolderId = f.optString("driveFolderId", "");
                        String name = f.optString("name", courseId);
                        if (driveFolderId.isEmpty() && courseId.startsWith("folder_")) {
                            driveFolderId = courseId.substring("folder_".length());
                        }
                        fresh.add(new FolderOption(driveFolderId, name, courseId));
                    }
                    runOnUiThread(() -> {
                        availableFolders.clear();
                        availableFolders.addAll(fresh);
                        bindDriveSpinner();
                        driveSyncStatusText.setText("Loaded " + availableFolders.size() + " subfolders from PIRATED root.");
                    });
                }
            } catch (Exception e) {
                runOnUiThread(() -> driveSyncStatusText.setText("Using default courses (" + e.getMessage() + ")"));
            }
        }));
    }

    private void syncSelectedFolder() {
        Object sel = driveFolderSpinner.getSelectedItem();
        if (!(sel instanceof FolderOption)) return;
        FolderOption opt = (FolderOption) sel;
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;

        progressBar.setVisibility(View.VISIBLE);
        driveSyncStatusText.setText("Scanning Google Drive for " + opt.name + "...");
        user.getIdToken(true).addOnSuccessListener(res -> executor.execute(() -> {
            try {
                List<Map<String, Object>> allRecords = new ArrayList<>();
                String cursor = null;
                boolean done = false;
                int batchNum = 0;

                while (!done && batchNum < 60) {
                    batchNum++;
                    JSONObject payload = new JSONObject();
                    payload.put("course", opt.courseKey);
                    if (opt.id != null && !opt.id.isEmpty()) payload.put("folderId", opt.id);
                    if (opt.name != null && !opt.name.isEmpty()) payload.put("courseName", opt.name);
                    if (cursor != null && !cursor.isEmpty()) payload.put("cursor", cursor);

                    JSONObject out = DriveApiClient.postJson("/media/index", res.getToken(), payload);
                    JSONArray recs = out.optJSONArray("records");
                    if (recs != null) {
                        for (int i = 0; i < recs.length(); i++) {
                            JSONObject r = recs.getJSONObject(i);
                            Map<String, Object> docMap = new HashMap<>();
                            docMap.put("driveFileId", r.optString("driveFileId", ""));
                            docMap.put("name", r.optString("name", "Untitled"));
                            docMap.put("itemType", r.optString("itemType", "file"));
                            docMap.put("mimeType", r.optString("mimeType", ""));
                            docMap.put("resourceType", r.optString("resourceType", "file"));
                            docMap.put("size", r.optLong("size", 0L));
                            docMap.put("durationSeconds", r.optLong("durationSeconds", 0L));
                            docMap.put("parentFolderId", r.optString("parentFolderId", ""));
                            docMap.put("course", opt.courseKey);
                            docMap.put("indexedBy", user.getUid());
                            docMap.put("indexedAt", FieldValue.serverTimestamp());
                            JSONArray pathArr = r.optJSONArray("path");
                            List<String> pathList = new ArrayList<>();
                            if (pathArr != null) {
                                for (int j = 0; j < pathArr.length(); j++) {
                                    pathList.add(pathArr.optString(j, ""));
                                }
                            }
                            docMap.put("path", pathList);
                            allRecords.add(docMap);
                        }
                    }
                    done = out.optBoolean("done", true);
                    cursor = out.isNull("nextCursor") ? null : out.optString("nextCursor", null);
                    final int soFar = allRecords.size();
                    final int curBatch = batchNum;
                    runOnUiThread(() -> driveSyncStatusText.setText("Scanned " + soFar + " items (batch " + curBatch + ")..."));
                }

                if (allRecords.isEmpty()) {
                    runOnUiThread(() -> {
                        progressBar.setVisibility(View.GONE);
                        driveSyncStatusText.setText("No files found inside " + opt.name + ".");
                    });
                    return;
                }

                runOnUiThread(() -> driveSyncStatusText.setText("Saving " + allRecords.size() + " items to Firestore..."));
                saveScannedRecordsToFirestore(opt.courseKey, opt.name, allRecords);
            } catch (Exception e) {
                runOnUiThread(() -> {
                    progressBar.setVisibility(View.GONE);
                    driveSyncStatusText.setText("Sync failed: " + e.getMessage());
                });
            }
        }));
    }

    private void saveScannedRecordsToFirestore(String courseKey, String courseName, List<Map<String, Object>> records) {
        Set<String> nextDocIds = new HashSet<>();
        for (Map<String, Object> rec : records) {
            nextDocIds.add(courseKey + "_" + rec.get("driveFileId"));
        }

        mDb.collection("courseContent").whereEqualTo("course", courseKey).get().addOnSuccessListener(existingSnap -> {
            List<WriteBatch> batches = new ArrayList<>();
            WriteBatch currentBatch = mDb.batch();
            int ops = 0;

            for (Map<String, Object> rec : records) {
                String docId = courseKey + "_" + rec.get("driveFileId");
                currentBatch.set(mDb.collection("courseContent").document(docId), rec);
                ops++;
                if (ops >= 400) {
                    batches.add(currentBatch);
                    currentBatch = mDb.batch();
                    ops = 0;
                }
            }
            for (DocumentSnapshot oldDoc : existingSnap.getDocuments()) {
                if (!nextDocIds.contains(oldDoc.getId())) {
                    currentBatch.delete(oldDoc.getReference());
                    ops++;
                    if (ops >= 400) {
                        batches.add(currentBatch);
                        currentBatch = mDb.batch();
                        ops = 0;
                    }
                }
            }
            if (ops > 0) batches.add(currentBatch);
            commitBatchesSequentially(batches, 0, courseName, records.size());
        }).addOnFailureListener(e -> {
            progressBar.setVisibility(View.GONE);
            driveSyncStatusText.setText("Firestore save failed: " + e.getMessage());
        });
    }

    private void commitBatchesSequentially(List<WriteBatch> batches, int index, String courseName, int totalCount) {
        if (index >= batches.size()) {
            progressBar.setVisibility(View.GONE);
            driveSyncStatusText.setText("Synced " + courseName + ": " + totalCount + " items saved to Firestore.");
            Toast.makeText(this, "Drive sync complete (" + totalCount + " items)", Toast.LENGTH_SHORT).show();
            return;
        }
        batches.get(index).commit()
                .addOnSuccessListener(u -> commitBatchesSequentially(batches, index + 1, courseName, totalCount))
                .addOnFailureListener(e -> {
                    progressBar.setVisibility(View.GONE);
                    driveSyncStatusText.setText("Batch save error: " + e.getMessage());
                });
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
                        r.courses.add(cid);
                        boolean paid = false;
                        String amt = "";
                        if (payMap != null && payMap.get(cid) instanceof Map) {
                            Map<String, Object> pm = (Map<String, Object>) payMap.get(cid);
                            paid = Boolean.TRUE.equals(pm.get("paid"));
                            if (pm.get("amount") != null) amt = String.valueOf(pm.get("amount"));
                        }
                        r.paidMap.put(cid, paid);
                        r.amountMap.put(cid, amt);
                        tags.add(cid + (paid ? (amt.isEmpty() ? " (Paid)" : " (Paid ₹" + amt + ")") : " (Unpaid)"));
                    }
                } else {
                    String single = d.getString("course");
                    if (single != null && !single.isEmpty()) {
                        r.courses.add(single);
                        tags.add(single);
                    }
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

    private void openUserEditorDialog(UserRow existing) {
        boolean isEdit = existing != null;
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setPadding(36, 24, 36, 24);
        scroll.addView(form);

        EditText nameInput = new EditText(this);
        nameInput.setHint("Full Name (required)");
        if (isEdit) nameInput.setText(existing.name);
        form.addView(nameInput);

        EditText phoneInput = new EditText(this);
        phoneInput.setHint("Phone (optional)");
        phoneInput.setInputType(InputType.TYPE_CLASS_PHONE);
        if (isEdit) phoneInput.setText(existing.phone);
        form.addView(phoneInput);

        EditText emailInput = new EditText(this);
        emailInput.setHint("Email (optional)");
        emailInput.setInputType(InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        if (isEdit) emailInput.setText(existing.contactEmail);
        form.addView(emailInput);

        TextView coursesHdr = new TextView(this);
        coursesHdr.setText("Courses & Payment per Course:");
        coursesHdr.setPadding(0, 18, 0, 8);
        form.addView(coursesHdr);

        Map<String, CheckBox> courseChecks = new HashMap<>();
        Map<String, CheckBox> paidChecks = new HashMap<>();
        Map<String, EditText> amountInputs = new HashMap<>();

        for (FolderOption opt : availableFolders) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setPadding(0, 6, 0, 10);

            CheckBox cbCourse = new CheckBox(this);
            cbCourse.setText(opt.name + " (" + opt.courseKey + ")");
            boolean hasCourse = isEdit ? existing.courses.contains(opt.courseKey) : "11_pcm".equals(opt.courseKey);
            cbCourse.setChecked(hasCourse);
            row.addView(cbCourse);

            LinearLayout payRow = new LinearLayout(this);
            payRow.setOrientation(LinearLayout.HORIZONTAL);
            CheckBox cbPaid = new CheckBox(this);
            cbPaid.setText("Paid");
            cbPaid.setChecked(isEdit && Boolean.TRUE.equals(existing.paidMap.get(opt.courseKey)));
            payRow.addView(cbPaid);

            EditText amtEt = new EditText(this);
            amtEt.setHint("Amount (₹)");
            amtEt.setInputType(InputType.TYPE_CLASS_NUMBER);
            if (isEdit && existing.amountMap.get(opt.courseKey) != null) {
                amtEt.setText(existing.amountMap.get(opt.courseKey));
            }
            payRow.addView(amtEt);
            row.addView(payRow);

            courseChecks.put(opt.courseKey, cbCourse);
            paidChecks.put(opt.courseKey, cbPaid);
            amountInputs.put(opt.courseKey, amtEt);
            form.addView(row);
        }

        new AlertDialog.Builder(this)
                .setTitle(isEdit ? "Edit " + existing.loginId : "Create Student Account")
                .setView(scroll)
                .setPositiveButton(isEdit ? "Save Changes" : "Generate Account", (dialog, which) -> {
                    String name = nameInput.getText().toString().trim();
                    if (name.length() < 2) {
                        Toast.makeText(this, "Name must be at least 2 characters.", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    try {
                        JSONObject payload = new JSONObject();
                        if (isEdit) payload.put("uid", existing.uid);
                        payload.put("name", name);
                        payload.put("role", "student");
                        payload.put("phone", phoneInput.getText().toString().trim());
                        payload.put("contactEmail", emailInput.getText().toString().trim());

                        JSONArray coursesArr = new JSONArray();
                        JSONObject coursePaymentsObj = new JSONObject();
                        for (FolderOption opt : availableFolders) {
                            CheckBox cb = courseChecks.get(opt.courseKey);
                            if (cb != null && cb.isChecked()) {
                                coursesArr.put(opt.courseKey);
                                JSONObject pm = new JSONObject();
                                CheckBox pCb = paidChecks.get(opt.courseKey);
                                EditText aEt = amountInputs.get(opt.courseKey);
                                pm.put("paid", pCb != null && pCb.isChecked());
                                pm.put("amount", aEt != null ? aEt.getText().toString().trim() : "");
                                coursePaymentsObj.put(opt.courseKey, pm);
                            }
                        }
                        if (coursesArr.length() == 0) {
                            Toast.makeText(this, "Select at least one course.", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        payload.put("courses", coursesArr);
                        payload.put("coursePayments", coursePaymentsObj);

                        if (isEdit) {
                            callAdminAction("updateUser", payload, "User updated.", false);
                        } else {
                            callAdminAction("create", payload, "Account created.", true);
                        }
                    } catch (Exception e) {
                        Toast.makeText(this, "Form error: " + e.getMessage(), Toast.LENGTH_LONG).show();
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void callAdminAction(String action, JSONObject payload, String successMsg, boolean showCredentials) {
        FirebaseUser user = mAuth.getCurrentUser();
        if (user == null) return;
        progressBar.setVisibility(View.VISIBLE);
        user.getIdToken(true).addOnSuccessListener(res -> executor.execute(() -> {
            try {
                payload.put("action", action);
                JSONObject out = DriveApiClient.postJson("/manage/accounts", res.getToken(), payload);
                runOnUiThread(() -> {
                    progressBar.setVisibility(View.GONE);
                    Toast.makeText(this, successMsg, Toast.LENGTH_SHORT).show();
                    if (showCredentials) {
                        JSONObject credObj = out.optJSONObject("credentials");
                        JSONObject src = credObj != null ? credObj : out;
                        String lid = src.optString("loginId", out.optString("loginId", ""));
                        String pwd = src.optString("temporaryPassword", out.optString("temporaryPassword", ""));
                        String uname = src.optString("name", out.optString("name", ""));
                        if (!pwd.isEmpty()) {
                            StringBuilder credsSb = new StringBuilder();
                            if (!uname.isEmpty()) credsSb.append("Name: ").append(uname).append("\n");
                            credsSb.append("Login ID: ").append(lid).append("\n");
                            credsSb.append("New Password: ").append(pwd).append("\n");
                            credsSb.append("Portal: ").append(AppConfig.PRIMARY_WEB_URL);
                            String creds = credsSb.toString();

                            TextView credView = new TextView(this);
                            credView.setText(creds);
                            credView.setTextIsSelectable(true);
                            credView.setTextSize(15f);
                            credView.setPadding(48, 32, 48, 16);

                            new AlertDialog.Builder(this)
                                    .setTitle("resetPassword".equals(action) ? "Password Reset Successfully" : "Student Account Created")
                                    .setView(credView)
                                    .setCancelable(false)
                                    .setPositiveButton("Copy Credentials", (d, w) -> {
                                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                                        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("PIRATED WEB Credentials", creds));
                                        Toast.makeText(this, "Credentials copied to clipboard.", Toast.LENGTH_SHORT).show();
                                    })
                                    .setNeutralButton("Share", (d, w) -> {
                                        Intent share = new Intent(Intent.ACTION_SEND);
                                        share.setType("text/plain");
                                        share.putExtra(Intent.EXTRA_TEXT, "PIRATED WEB Login Details\n" + creds);
                                        startActivity(Intent.createChooser(share, "Share Credentials"));
                                    })
                                    .setNegativeButton("Done", null)
                                    .show();
                        } else {
                            Toast.makeText(this, "Action succeeded, but no password was returned.", Toast.LENGTH_LONG).show();
                        }
                    }
                    loadUsers();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    progressBar.setVisibility(View.GONE);
                    Toast.makeText(this, "Error: " + e.getMessage(), Toast.LENGTH_LONG).show();
                });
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

    private void publishNotification() {
        FirebaseUser admin = mAuth.getCurrentUser();
        if (admin == null) return;
        String title = notifyTitleInput.getText().toString().trim();
        String msg = notifyMessageInput.getText().toString().trim();
        if (title.isEmpty() || msg.isEmpty()) {
            Toast.makeText(this, "Title and message are required.", Toast.LENGTH_SHORT).show();
            return;
        }
        String prio = String.valueOf(notifyPrioritySpinner.getSelectedItem());
        String aud = String.valueOf(notifyAudienceSpinner.getSelectedItem());

        Map<String, Object> doc = new HashMap<>();
        doc.put("title", title);
        doc.put("message", msg);
        doc.put("priority", prio);
        doc.put("audience", "all".equals(aud) ? "all" : "course");
        if ("11_pcm".equals(aud)) doc.put("courses", Collections.singletonList("11_pcm"));
        else if ("12_pcm".equals(aud)) doc.put("courses", Collections.singletonList("12_pcm"));
        else if ("both".equals(aud)) doc.put("courses", Arrays.asList("11_pcm", "12_pcm"));
        else doc.put("courses", new ArrayList<String>());
        doc.put("active", true);
        doc.put("createdBy", admin.getUid());
        doc.put("createdAt", FieldValue.serverTimestamp());

        mDb.collection("notifications").add(doc).addOnSuccessListener(ref -> {
            notifyTitleInput.setText("");
            notifyMessageInput.setText("");
            Toast.makeText(this, "Notification published.", Toast.LENGTH_SHORT).show();
            loadNotifications();
        }).addOnFailureListener(e -> Toast.makeText(this, "Failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
    }

    private void loadNotifications() {
        sentNotificationsList.removeAllViews();
        mDb.collection("notifications").get().addOnSuccessListener(snap -> {
            if (snap.isEmpty()) {
                TextView empty = new TextView(this);
                empty.setText("No sent notifications yet.");
                empty.setTextColor(getResources().getColor(R.color.text_muted, null));
                sentNotificationsList.addView(empty);
                return;
            }
            for (DocumentSnapshot d : snap.getDocuments()) {
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackgroundColor(getResources().getColor(R.color.surface_card, null));
                card.setPadding(24, 18, 24, 18);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lp.bottomMargin = 16;
                card.setLayoutParams(lp);

                TextView t = new TextView(this);
                t.setText((d.getString("title") != null ? d.getString("title") : "Notification")
                        + " [" + (d.getString("priority") != null ? d.getString("priority") : "normal") + "]");
                t.setTextColor(getResources().getColor(R.color.text_primary, null));
                card.addView(t);

                TextView m = new TextView(this);
                m.setText(d.getString("message") != null ? d.getString("message") : "");
                m.setTextColor(getResources().getColor(R.color.text_muted, null));
                card.addView(m);

                Button del = new Button(this);
                del.setText("Delete");
                del.setAllCaps(false);
                del.setOnClickListener(v -> mDb.collection("notifications").document(d.getId()).delete()
                        .addOnSuccessListener(u -> loadNotifications()));
                card.addView(del);

                sentNotificationsList.addView(card);
            }
        });
    }

    private void loadReferrals() {
        referralsListContainer.removeAllViews();
        mDb.collection("referrals").get().addOnSuccessListener(snap -> {
            if (snap.isEmpty()) {
                TextView empty = new TextView(this);
                empty.setText("No referrals submitted yet.");
                empty.setTextColor(getResources().getColor(R.color.text_muted, null));
                referralsListContainer.addView(empty);
                return;
            }
            for (DocumentSnapshot d : snap.getDocuments()) {
                TextView tv = new TextView(this);
                String name = d.getString("referredName") != null ? d.getString("referredName") : d.getId();
                String phone = d.getString("referredPhone") != null ? d.getString("referredPhone") : "";
                String status = d.getString("status") != null ? d.getString("status") : "pending";
                tv.setText(name + (phone.isEmpty() ? "" : " · " + phone) + " · Status: " + status);
                tv.setTextColor(getResources().getColor(R.color.text_primary, null));
                tv.setBackgroundColor(getResources().getColor(R.color.surface_card, null));
                tv.setPadding(24, 18, 24, 18);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                lp.bottomMargin = 14;
                tv.setLayoutParams(lp);
                referralsListContainer.addView(tv);
            }
        });
    }

    private void loadSettings() {
        mDb.collection("settings").document("dashboard").get().addOnSuccessListener(d -> {
            if (!d.exists()) return;
            settingsSupportEmailInput.setText(d.getString("supportEmail") != null ? d.getString("supportEmail") : "");
            settingsAvailabilityInput.setText(d.getString("supportAvailability") != null ? d.getString("supportAvailability") : "");
            settingsFeatureInfoInput.setText(d.getString("featureInfo") != null ? d.getString("featureInfo") : "");
            settingsTimetableInput.setText(d.getString("timetableText") != null ? d.getString("timetableText") : "");
            settingsMaintenanceCheck.setChecked(Boolean.TRUE.equals(d.getBoolean("maintenanceMode")));
            Long apkCode = d.getLong("apkLatestVersionCode");
            settingsApkVersionCodeInput.setText(apkCode != null ? String.valueOf(apkCode) : "");
            String apkName = d.getString("apkLatestVersionName");
            settingsApkVersionNameInput.setText(apkName != null ? apkName : "");
            String apkMsg = d.getString("apkUpdateMessage");
            settingsApkUpdateMsgInput.setText(apkMsg != null ? apkMsg : "");
            settingsApkForceUpdateCheck.setChecked(Boolean.TRUE.equals(d.getBoolean("apkForceUpdate")));
        });
    }

    private void saveSettings() {
        Map<String, Object> data = new HashMap<>();
        data.put("supportEmail", settingsSupportEmailInput.getText().toString().trim());
        data.put("supportAvailability", settingsAvailabilityInput.getText().toString().trim());
        data.put("featureInfo", settingsFeatureInfoInput.getText().toString().trim());
        data.put("timetableText", settingsTimetableInput.getText().toString().trim());
        data.put("maintenanceMode", settingsMaintenanceCheck.isChecked());
        String codeStr = settingsApkVersionCodeInput.getText().toString().trim();
        if (!codeStr.isEmpty()) {
            try {
                int parsedCode = Integer.parseInt(codeStr);
                data.put("apkLatestVersionCode", parsedCode);
                if (settingsApkForceUpdateCheck.isChecked()) {
                    data.put("apkMinVersionCode", parsedCode);
                }
            } catch (NumberFormatException ignored) {}
        }
        data.put("apkLatestVersionName", settingsApkVersionNameInput.getText().toString().trim());
        data.put("apkUpdateMessage", settingsApkUpdateMsgInput.getText().toString().trim());
        data.put("apkForceUpdate", settingsApkForceUpdateCheck.isChecked());
        data.put("updatedAt", FieldValue.serverTimestamp());

        mDb.collection("settings").document("dashboard").set(data, SetOptions.merge())
                .addOnSuccessListener(u -> Toast.makeText(this, "Settings saved.", Toast.LENGTH_SHORT).show())
                .addOnFailureListener(e -> Toast.makeText(this, "Save failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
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
            h.editBtn.setVisibility(isStudent ? View.VISIBLE : View.GONE);
            h.issueBtn.setVisibility(isStudent ? View.VISIBLE : View.GONE);
            h.resetPwdBtn.setVisibility(isSelf ? View.GONE : View.VISIBLE);
            h.suspendBtn.setVisibility(isSelf ? View.GONE : View.VISIBLE);
            h.deleteBtn.setVisibility(isSelf || !isStudent ? View.GONE : View.VISIBLE);
            h.suspendBtn.setText(u.suspended ? "Restore" : "Suspend");

            h.editBtn.setOnClickListener(v -> openUserEditorDialog(u));
            h.issueBtn.setOnClickListener(v -> issueReferralCode(u));
            h.resetPwdBtn.setOnClickListener(v -> new AlertDialog.Builder(AdminActivity.this)
                    .setTitle("Reset password?")
                    .setMessage("Generate a new temporary password for " + u.loginId + "?")
                    .setPositiveButton("Reset", (d, w) -> {
                        try {
                            JSONObject p = new JSONObject();
                            p.put("uid", u.uid);
                            callAdminAction("resetPassword", p, "Password reset.", true);
                        } catch (Exception ignored) {}
                    })
                    .setNegativeButton("Cancel", null)
                    .show());
            h.suspendBtn.setOnClickListener(v -> {
                try {
                    JSONObject p = new JSONObject();
                    p.put("uid", u.uid);
                    p.put("suspended", !u.suspended);
                    callAdminAction("setSuspended", p, u.suspended ? "User restored." : "User suspended.", false);
                } catch (Exception ignored) {}
            });
            h.deleteBtn.setOnClickListener(v -> new AlertDialog.Builder(AdminActivity.this)
                    .setTitle("Remove user?")
                    .setMessage("Permanently delete " + u.loginId + "? This cannot be undone.")
                    .setPositiveButton("Remove", (d, w) -> {
                        try {
                            JSONObject p = new JSONObject();
                            p.put("uid", u.uid);
                            callAdminAction("delete", p, "User removed.", false);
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
            Button editBtn, issueBtn, resetPwdBtn, suspendBtn, deleteBtn;

            VH(View v) {
                super(v);
                title = v.findViewById(R.id.adminUserTitle);
                meta = v.findViewById(R.id.adminUserMeta);
                contact = v.findViewById(R.id.adminUserContact);
                editBtn = v.findViewById(R.id.adminEditUserBtn);
                issueBtn = v.findViewById(R.id.adminIssueCodeBtn);
                resetPwdBtn = v.findViewById(R.id.adminResetPwdBtn);
                suspendBtn = v.findViewById(R.id.adminSuspendBtn);
                deleteBtn = v.findViewById(R.id.adminDeleteBtn);
            }
        }
    }
}
