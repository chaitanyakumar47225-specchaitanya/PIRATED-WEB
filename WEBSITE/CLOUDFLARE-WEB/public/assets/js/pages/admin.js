import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { APP } from "../shared/config.js";
import { courseLabel, getAllowedCourses, loadCourseCatalog, registerCourseLabels, requireSession } from "../shared/auth.js";
import { listRootDriveFolders, scanDriveCourse } from "../shared/drive.js";
import {
  downloadJson,
  escapeHtml,
  formatDateTime,
  normalizeLoginId,
  randomCode,
  setStatus,
  sha256
} from "../shared/utils.js";
import { fillUserUi, renderEmpty, setBusy, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession({ adminOnly: true });
if (!session) throw new Error("Administrator session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

let rootFolders = Array.isArray(session.catalog) && session.catalog.length
  ? session.catalog.map((c) => ({ id: c.id, driveFolderId: c.driveFolderId || "", name: c.name || courseLabel(c.id) }))
  : [
      { id: "11_pcm", driveFolderId: APP.class11FolderId, name: "Class 11 PCM" },
      { id: "12_pcm", driveFolderId: APP.class12FolderId, name: "Class 12 PCM" }
    ];
let usersByUid = new Map();

function renderCourseCheckboxes(container, selectedCourses = [], coursePayments = {}) {
  if (!container) return;
  const selectedSet = new Set(selectedCourses);
  const allFolderIds = new Set(rootFolders.map((f) => f.id));
  const extraCourses = selectedCourses
    .filter((cid) => cid && !allFolderIds.has(cid))
    .map((cid) => ({ id: cid, name: courseLabel(cid), driveFolderId: "" }));
  const rows = [...rootFolders, ...extraCourses];

  container.innerHTML = rows.map((folder) => {
    const checked = selectedSet.has(folder.id);
    const pay = coursePayments?.[folder.id] || {};
    const paid = pay.paid === true;
    const amount = pay.amount || "";
    return `
      <div class="list-item" data-course-row="${escapeHtml(folder.id)}" style="flex-wrap:wrap; gap:10px; padding:10px 12px;">
        <label class="checkbox" style="margin:0; flex:1 1 180px;">
          <input type="checkbox" data-course-access="${escapeHtml(folder.id)}" ${checked ? "checked" : ""}>
          <span><strong>${escapeHtml(folder.name)}</strong></span>
        </label>
        <label class="checkbox" style="margin:0;">
          <input type="checkbox" data-course-paid="${escapeHtml(folder.id)}" ${paid ? "checked" : ""}>
          <span>Paid</span>
        </label>
        <input class="input" type="text" inputmode="decimal" maxlength="20" placeholder="Amount (₹)" data-course-amount="${escapeHtml(folder.id)}" value="${escapeHtml(amount)}" style="width:120px; padding:6px 10px;">
      </div>`;
  }).join("");
}

function readCourseSelection(container) {
  const courses = [];
  const coursePayments = {};
  if (!container) return { courses, coursePayments };
  container.querySelectorAll("[data-course-row]").forEach((row) => {
    const cid = row.dataset.courseRow;
    const accessBox = row.querySelector("[data-course-access]");
    const paidBox = row.querySelector("[data-course-paid]");
    const amountInput = row.querySelector("[data-course-amount]");
    if (accessBox?.checked) {
      courses.push(cid);
      coursePayments[cid] = {
        paid: Boolean(paidBox?.checked),
        amount: String(amountInput?.value || "").trim()
      };
    }
  });
  return { courses, coursePayments };
}

function populateDriveCourseSelect() {
  const select = document.getElementById("driveCourse");
  if (!select) return;
  const previous = select.value;
  select.innerHTML = rootFolders
    .map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`)
    .join("");
  if (previous && rootFolders.some((f) => f.id === previous)) {
    select.value = previous;
  }
}

async function syncRootFoldersFromDrive(showStatus = false) {
  const status = document.getElementById("driveStatus");
  try {
    const res = await listRootDriveFolders();
    if (Array.isArray(res.folders) && res.folders.length) {
      rootFolders = res.folders;
      registerCourseLabels(rootFolders);
      const batch = writeBatch(db);
      rootFolders.forEach((folder) => {
        batch.set(doc(db, "courses", folder.id), {
          id: folder.id,
          driveFolderId: folder.driveFolderId,
          name: folder.name,
          updatedAt: serverTimestamp(),
          updatedBy: session.user.uid
        }, { merge: true });
      });
      await batch.commit().catch((err) => console.warn("Could not save courses catalog:", err));
      populateDriveCourseSelect();
      renderCourseCheckboxes(document.getElementById("createUserCoursesList"), [rootFolders[0].id], {});
      if (showStatus) {
        setStatus(status, `Loaded ${rootFolders.length} folders from your root PIRATED Drive folder.`, "success");
        showToast(`Found ${rootFolders.length} root folders.`, "success");
      }
      return true;
    }
  } catch (err) {
    console.warn("Could not fetch root Drive folders:", err);
    if (showStatus) {
      setStatus(status, err.message || "Could not refresh root folders.", "error");
    }
  }
  populateDriveCourseSelect();
  renderCourseCheckboxes(document.getElementById("createUserCoursesList"), [rootFolders[0]?.id || "11_pcm"], {});
  return false;
}

function activatePanel(name) {
  document.querySelectorAll("[data-admin-tab]").forEach((button) => button.classList.toggle("active", button.dataset.adminTab === name));
  document.querySelectorAll("[data-admin-panel]").forEach((panel) => { panel.hidden = panel.dataset.adminPanel !== name; });
}
document.querySelectorAll("[data-admin-tab]").forEach((button) => button.addEventListener("click", () => activatePanel(button.dataset.adminTab)));

function audienceFromSelection(value) {
  if (value === "all") return { audience: "all", courses: [], userUids: [] };
  if (value === "11_pcm") return { audience: "course", courses: ["11_pcm"], userUids: [] };
  if (value === "12_pcm") return { audience: "course", courses: ["12_pcm"], userUids: [] };
  if (value === "both") return { audience: "course", courses: ["11_pcm", "12_pcm"], userUids: [] };
  return { audience: "user", courses: [], userUids: [] };
}

const notificationAudience = document.getElementById("notificationAudience");
notificationAudience.addEventListener("change", () => {
  document.getElementById("notificationUsersField").hidden = notificationAudience.value !== "user";
});

document.getElementById("notificationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = document.getElementById("publishNotificationButton");
  const status = document.getElementById("notificationStatus");
  const audience = audienceFromSelection(notificationAudience.value);
  if (audience.audience === "user") {
    audience.userUids = document.getElementById("notificationUsers").value.split(/\s+/).map((item) => item.trim()).filter(Boolean);
    if (!audience.userUids.length) {
      setStatus(status, "Enter at least one Firebase UID.", "error");
      return;
    }
  }
  const rawLinkPage = document.getElementById("notificationLink").value.trim();
  const linkPage = rawLinkPage && /^\/?[a-z0-9-]+\.html(?:\?.*)?$/i.test(rawLinkPage)
    ? `/${rawLinkPage.replace(/^\/+/, "")}`
    : "";
  setBusy(button, true, "Publishing…");
  try {
    await addDoc(collection(db, "notifications"), {
      title: document.getElementById("notificationTitle").value.trim(),
      message: document.getElementById("notificationMessage").value.trim(),
      priority: document.getElementById("notificationPriority").value,
      type: "admin-message",
      ...audience,
      linkPage,
      active: true,
      createdBy: session.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      expiresAt: null
    });
    event.currentTarget.reset();
    document.getElementById("notificationUsersField").hidden = true;
    setStatus(status, "Notification published.", "success");
    await loadNotifications();
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "Notification publish failed.", "error");
  } finally {
    setBusy(button, false);
  }
});

document.getElementById("refreshNotifications").addEventListener("click", loadNotifications);
async function loadNotifications() {
  const container = document.getElementById("adminNotificationList");
  container.innerHTML = '<div class="skeleton"></div>';
  try {
    const snapshot = await getDocs(collection(db, "notifications"));
    const items = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    if (!items.length) return renderEmpty(container, "No notifications", "Published notifications appear here.");
    container.innerHTML = items.map((item) => `<article class="list-item"><div class="list-item-main"><div><span class="badge ${item.active ? "badge-success" : ""}">${item.active ? "active" : "inactive"}</span><span class="pill">${escapeHtml(item.audience)}</span></div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.message)}</p><small>${formatDateTime(item.createdAt)}</small></div><div class="list-item-actions"><button class="button button-secondary button-small" data-toggle-notification="${item.id}" data-active="${item.active !== false}">${item.active !== false ? "Deactivate" : "Activate"}</button><button class="button button-danger button-small" data-delete-notification="${item.id}">Delete</button></div></article>`).join("");
    container.querySelectorAll("[data-toggle-notification]").forEach((button) => button.addEventListener("click", async () => {
      await updateDoc(doc(db, "notifications", button.dataset.toggleNotification), { active: button.dataset.active !== "true", updatedAt: serverTimestamp() });
      await loadNotifications();
    }));
    container.querySelectorAll("[data-delete-notification]").forEach((button) => button.addEventListener("click", async () => {
      if (!confirm("Delete this notification?")) return;
      await deleteDoc(doc(db, "notifications", button.dataset.deleteNotification));
      await loadNotifications();
    }));
  } catch (error) {
    console.error(error);
    renderEmpty(container, "Notifications unavailable", error.message);
  }
}

// Announcements

document.getElementById("announcementForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("announcementStatus");
  const audience = audienceFromSelection(document.getElementById("announcementAudience").value);
  try {
    await addDoc(collection(db, "announcements"), {
      title: document.getElementById("announcementTitle").value.trim(),
      message: document.getElementById("announcementMessage").value.trim(),
      audience: audience.audience,
      courses: audience.courses,
      active: true,
      createdBy: session.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    event.currentTarget.reset();
    setStatus(status, "Announcement published.", "success");
    await loadAnnouncements();
  } catch (error) {
    setStatus(status, error.message, "error");
  }
});

async function loadAnnouncements() {
  const container = document.getElementById("announcementList");
  const snapshot = await getDocs(collection(db, "announcements"));
  const items = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  if (!items.length) return renderEmpty(container, "No announcements", "Dashboard announcements appear here.");
  container.innerHTML = items.map((item) => `<article class="list-item"><div class="list-item-main"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.message)}</p><small>${formatDateTime(item.createdAt)}</small></div><div class="list-item-actions"><button class="button button-danger button-small" data-delete-announcement="${item.id}">Delete</button></div></article>`).join("");
  container.querySelectorAll("[data-delete-announcement]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Delete this announcement?")) return;
    await deleteDoc(doc(db, "announcements", button.dataset.deleteAnnouncement));
    await loadAnnouncements();
  }));
}

// Private Drive synchronisation
let driveRecords = [];
const driveProgressCard = document.getElementById("driveProgressCard");
const driveProgressTitle = document.getElementById("driveProgressTitle");
const driveProgressValue = document.getElementById("driveProgressValue");
const driveProgressText = document.getElementById("driveProgressText");
const driveProgressBar = document.getElementById("driveProgressBar");
const driveConnectionCard = document.getElementById("driveConnectionCard");
const driveConnectionTitle = document.getElementById("driveConnectionTitle");
const driveConnectionText = document.getElementById("driveConnectionText");

function updateDriveConnection(state, title, text) {
  driveConnectionCard.dataset.state = state;
  driveConnectionTitle.textContent = title;
  driveConnectionText.textContent = text;
}

function updateDriveProgress(progress) {
  driveProgressCard.hidden = false;
  driveProgressCard.dataset.phase = progress.phase || "scanning";
  driveProgressTitle.textContent = progress.phase === "complete" ? "Drive scan complete" : "Synchronising course content";
  driveProgressValue.textContent = `${Number(progress.scannedTotal || 0)} items`;
  driveProgressText.textContent = progress.message || "Working…";
  const batchProgress = progress.phase === "complete" ? 100 : Math.min(92, 12 + Number(progress.batch || 0) * 8);
  driveProgressBar.style.width = `${batchProgress}%`;
}

document.getElementById("scanDriveButton").addEventListener("click", async () => {
  const button = document.getElementById("scanDriveButton");
  const status = document.getElementById("driveStatus");
  const course = document.getElementById("driveCourse").value;
  setBusy(button, true, "Synchronising…");
  setStatus(status, "");
  updateDriveConnection("checking", "Checking private Drive", "Verifying Netlify secrets, service-account access, and the shared root folder.");
  updateDriveProgress({ phase: "authorizing", message: "Checking the secure connection…", scannedTotal: 0, batch: 0 });

  const selectedFolder = rootFolders.find((f) => f.id === course);
  try {
    driveRecords = await scanDriveCourse({
      course,
      folderId: selectedFolder?.driveFolderId || "",
      courseName: selectedFolder?.name || "",
      onProgress: updateDriveProgress
    });
    updateDriveConnection("connected", "Private Drive connected", "The service account can read the assigned course folder and preserve its exact names.");

    if (!driveRecords.length) {
      throw new Error("No course items were found. The existing Firestore index was left unchanged.");
    }

    setStatus(status, `Saving ${driveRecords.length} exact Drive items safely…`);
    const current = await getDocs(query(collection(db, "courseContent"), where("course", "==", course)));
    const nextIds = new Set(driveRecords.map((record) => `${course}_${record.driveFileId}`));

    // Write the new index first. Existing content remains usable if a later batch fails.
    for (let offset = 0; offset < driveRecords.length; offset += 450) {
      const batch = writeBatch(db);
      driveRecords.slice(offset, offset + 450).forEach((record) => {
        batch.set(doc(db, "courseContent", `${course}_${record.driveFileId}`), {
          ...record,
          indexedAt: serverTimestamp(),
          indexedBy: session.user.uid
        });
      });
      await batch.commit();
    }

    const stale = current.docs.filter((item) => !nextIds.has(item.id));
    for (let offset = 0; offset < stale.length; offset += 450) {
      const batch = writeBatch(db);
      stale.slice(offset, offset + 450).forEach((item) => batch.delete(item.ref));
      await batch.commit();
    }

    updateDriveProgress({ phase: "complete", message: `Synchronised ${driveRecords.length} Drive items successfully.`, scannedTotal: driveRecords.length });
    setStatus(status, `Exact Drive mirror synchronised: ${driveRecords.length} items indexed and ${stale.length} obsolete records removed.`, "success");
    renderDrivePreview();
  } catch (error) {
    console.error(error);
    updateDriveConnection("error", "Private Drive needs attention", error.message || "The secure connection failed.");
    driveProgressCard.dataset.phase = "error";
    driveProgressTitle.textContent = "Synchronisation stopped";
    driveProgressText.textContent = error.message || "Check Netlify Function logs and environment variables.";
    setStatus(status, error.message || "Private Drive synchronisation failed. Check Netlify Function logs and environment variables.", "error");
  } finally {
    setBusy(button, false);
  }
});

function renderDrivePreview() {
  const container = document.getElementById("drivePreview");
  if (!driveRecords.length) return renderEmpty(container, "No scan data", "Run a Drive scan first.");
  container.innerHTML = driveRecords.slice(0, 40).map((item) => `<article class="list-item"><div class="list-item-main"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml((item.path || []).join(" / "))}</small></div><span class="badge badge-success">${item.itemType === "file" ? "File" : "Folder"}</span></article>`).join("") + (driveRecords.length > 40 ? `<p class="field-help">Showing 40 of ${driveRecords.length} indexed items.</p>` : "");
}

document.getElementById("refreshRootFoldersButton")?.addEventListener("click", async () => {
  const btn = document.getElementById("refreshRootFoldersButton");
  setBusy(btn, true, "Refreshing…");
  try {
    await syncRootFoldersFromDrive(true);
    await loadUsers();
  } finally {
    setBusy(btn, false);
  }
});

document.getElementById("exportDriveButton").addEventListener("click", async () => {
  const course = document.getElementById("driveCourse").value;
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", course)));
  downloadJson(`pirated-web-${course}-drive-index.json`, snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
});

// Referrals

document.getElementById("refreshReferrals").addEventListener("click", loadReferrals);
async function loadReferrals() {
  const container = document.getElementById("adminReferralList");
  const snapshot = await getDocs(collection(db, "referrals"));
  const referrals = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).sort((a, b) => (b.submittedAt?.toMillis?.() || 0) - (a.submittedAt?.toMillis?.() || 0));
  if (!referrals.length) return renderEmpty(container, "No referrals", "Submitted referrals appear here.");
  container.innerHTML = referrals.map((referral) => `<article class="list-item"><div class="list-item-main"><div><span class="badge ${referral.status === "approved" ? "badge-success" : referral.status === "rejected" ? "badge-danger" : "badge-warning"}">${escapeHtml(referral.status)}</span></div><strong>${escapeHtml(referral.referrerLoginId)} → ${escapeHtml(referral.referredLoginId)}</strong><p>UPI: ${escapeHtml(referral.upiId)}</p><small>${formatDateTime(referral.submittedAt)}</small></div><div class="list-item-actions"><button class="button button-success button-small" data-referral-status="approved" data-referral-id="${referral.id}">Approve</button><button class="button button-danger button-small" data-referral-status="rejected" data-referral-id="${referral.id}">Reject</button></div></article>`).join("");
  container.querySelectorAll("[data-referral-status]").forEach((button) => button.addEventListener("click", async () => {
    await updateDoc(doc(db, "referrals", button.dataset.referralId), { status: button.dataset.referralStatus, reviewedBy: session.user.uid, reviewedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await loadReferrals();
  }));
}

// Users

const userForm = document.getElementById("userForm");
const userRole = document.getElementById("userRole");
const userCourseHelp = document.getElementById("userCourseHelp");
const createUserCoursesField = document.getElementById("createUserCoursesField");
const createUserCoursesList = document.getElementById("createUserCoursesList");
const credentialModal = document.getElementById("credentialModal");
const editUserModal = document.getElementById("editUserModal");
const editUserForm = document.getElementById("editUserForm");
const editUserCoursesList = document.getElementById("editUserCoursesList");
let visibleCredentials = null;

function syncUserCourseOptions() {
  const admin = userRole.value === "admin";
  if (createUserCoursesField) createUserCoursesField.hidden = admin;
  if (admin) {
    userCourseHelp.textContent = "Administrators have access to all courses (must be provisioned in Firebase Console).";
  } else {
    userCourseHelp.textContent = "Select one or more root Drive folders and mark payment per course. You can edit access and payments anytime.";
  }
}

userRole.addEventListener("change", syncUserCourseOptions);
syncUserCourseOptions();

async function adminUserRequest(action, payload = {}) {
  const idToken = await session.user.getIdToken(true);
  const response = await fetch("/api/admin/users", {
    method: "POST",
    headers: {
      authorization: `Bearer ${idToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ action, ...payload })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `User management failed (${response.status}).`);
  return data;
}

function courseDisplay(course) {
  if (course === "admin_11x12_pcm") return "All courses";
  return courseLabel(course);
}

function openCredentialModal(credentials) {
  visibleCredentials = credentials;
  document.getElementById("credentialLoginId").textContent = credentials.loginId || "—";
  document.getElementById("credentialPassword").textContent = credentials.temporaryPassword || "—";
  document.getElementById("credentialName").textContent = credentials.name || "—";
  const courseList = Array.isArray(credentials.courses) && credentials.courses.length
    ? credentials.courses.map(courseDisplay).join(", ")
    : courseDisplay(credentials.course);
  document.getElementById("credentialRoleCourse").textContent = `${credentials.role === "admin" ? "Administrator" : "Student"} · ${courseList}`;
  setStatus(document.getElementById("credentialStatus"));
  credentialModal.hidden = false;
  document.body.classList.add("modal-open");
  document.getElementById("copyAllCredentials").focus();
}

function closeCredentialModal() {
  visibleCredentials = null;
  credentialModal.hidden = true;
  document.body.classList.remove("modal-open");
  document.getElementById("createUserButton").focus();
}

function openEditUserModal(user) {
  if (!user || !editUserModal) return;
  document.getElementById("editUserUid").value = user.uid;
  document.getElementById("editUserModalTitle").textContent = `Edit ${user.name || user.loginId || "user"}`;
  document.getElementById("editUserName").value = user.name || "";
  document.getElementById("editUserPhone").value = user.phone || "";
  document.getElementById("editUserEmail").value = user.contactEmail || "";
  const assigned = Array.isArray(user.courses) && user.courses.length
    ? user.courses
    : (user.course ? [user.course] : []);
  const payments = user.coursePayments && typeof user.coursePayments === "object"
    ? user.coursePayments
    : (assigned.length === 1 ? { [assigned[0]]: { paid: user.paymentPaid === true, amount: user.paymentAmount || "" } } : {});
  renderCourseCheckboxes(editUserCoursesList, assigned, payments);
  setStatus(document.getElementById("editUserStatus"));
  editUserModal.hidden = false;
  document.body.classList.add("modal-open");
}

function closeEditUserModal() {
  if (!editUserModal) return;
  editUserModal.hidden = true;
  document.body.classList.remove("modal-open");
}

async function copyCredentialText(value, successMessage) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    setStatus(document.getElementById("credentialStatus"), successMessage, "success");
  } catch {
    setStatus(document.getElementById("credentialStatus"), "Clipboard access was blocked. Select and copy the value manually.", "error");
  }
}

document.getElementById("closeCredentialModal").addEventListener("click", closeCredentialModal);
document.getElementById("doneCredentialModal").addEventListener("click", closeCredentialModal);
credentialModal.addEventListener("click", (event) => {
  if (event.target === credentialModal) closeCredentialModal();
});
document.getElementById("closeEditUserModal")?.addEventListener("click", closeEditUserModal);
document.getElementById("cancelEditUserModal")?.addEventListener("click", closeEditUserModal);
editUserModal?.addEventListener("click", (event) => {
  if (event.target === editUserModal) closeEditUserModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !credentialModal.hidden) closeCredentialModal();
  if (event.key === "Escape" && editUserModal && !editUserModal.hidden) closeEditUserModal();
});
document.getElementById("copyLoginId").addEventListener("click", () => copyCredentialText(visibleCredentials?.loginId, "Login ID copied."));
document.getElementById("copyTemporaryPassword").addEventListener("click", () => copyCredentialText(visibleCredentials?.temporaryPassword, "Temporary password copied."));
document.getElementById("copyAllCredentials").addEventListener("click", () => {
  if (!visibleCredentials) return;
  return copyCredentialText(
    `Login ID: ${visibleCredentials.loginId}\nTemporary password: ${visibleCredentials.temporaryPassword}`,
    "Login ID and temporary password copied."
  );
});

userForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("userStatus");
  const button = document.getElementById("createUserButton");
  const { courses, coursePayments } = readCourseSelection(createUserCoursesList);
  if (userRole.value !== "admin" && !courses.length) {
    setStatus(status, "Select at least one course folder for the student.", "error");
    return;
  }
  setBusy(button, true, "Generating…");
  setStatus(status);
  try {
    const result = await adminUserRequest("create", {
      name: document.getElementById("userName").value.trim(),
      phone: document.getElementById("userPhone").value.trim(),
      contactEmail: document.getElementById("userEmail").value.trim(),
      role: userRole.value,
      course: courses[0] || "11_pcm",
      courses,
      coursePayments
    });
    userForm.reset();
    syncUserCourseOptions();
    renderCourseCheckboxes(createUserCoursesList, [rootFolders[0]?.id || "11_pcm"], {});
    setStatus(status, "Account created. Copy the temporary credentials from the secure popup.", "success");
    openCredentialModal(result.credentials);
    await loadUsers();
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "User creation failed.", "error");
  } finally {
    setBusy(button, false);
  }
});

editUserForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const uid = document.getElementById("editUserUid").value;
  const status = document.getElementById("editUserStatus");
  const button = document.getElementById("saveEditUserButton");
  const { courses, coursePayments } = readCourseSelection(editUserCoursesList);
  if (!courses.length) {
    setStatus(status, "Select at least one course folder.", "error");
    return;
  }
  setBusy(button, true, "Saving…");
  setStatus(status);
  try {
    await adminUserRequest("updateUser", {
      uid,
      name: document.getElementById("editUserName").value.trim(),
      phone: document.getElementById("editUserPhone").value.trim(),
      contactEmail: document.getElementById("editUserEmail").value.trim(),
      courses,
      coursePayments
    });
    showToast("User access and payments updated.", "success");
    closeEditUserModal();
    await loadUsers();
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "Could not update user.", "error");
  } finally {
    setBusy(button, false);
  }
});

document.getElementById("refreshUsers").addEventListener("click", loadUsers);
async function loadUsers() {
  const container = document.getElementById("adminUserList");
  const snapshot = await getDocs(collection(db, "users"));
  const users = snapshot.docs.map((item) => ({ uid: item.id, ...item.data() })).sort((a, b) => String(a.loginId).localeCompare(String(b.loginId), undefined, { numeric: true }));
  usersByUid = new Map(users.map((u) => [u.uid, u]));
  if (!users.length) return renderEmpty(container, "No user profiles", "Create the first student account above.");
  container.innerHTML = users.map((user) => {
    const assigned = user.role === "admin"
      ? []
      : (Array.isArray(user.courses) && user.courses.length ? user.courses : (user.course ? [user.course] : []));
    const courseBadges = assigned.map((cid) => {
      const p = user.coursePayments?.[cid];
      const paid = p ? p.paid === true : (assigned.length === 1 && user.paymentPaid === true);
      const amt = p ? (p.amount || "") : (assigned.length === 1 ? (user.paymentAmount || "") : "");
      const statusText = paid ? (amt ? `Paid ₹${amt}` : "Paid") : "Unpaid";
      return `<span class="badge ${paid ? "badge-success" : "badge-warning"}">${escapeHtml(courseDisplay(cid))} · ${escapeHtml(statusText)}</span>`;
    }).join(" ");
    const contactParts = [];
    if (user.phone) contactParts.push(`Phone: ${escapeHtml(user.phone)}`);
    if (user.contactEmail) contactParts.push(`Email: ${escapeHtml(user.contactEmail)}`);
    const contactLine = contactParts.length ? `<small style="display:block; margin-top:2px;">${contactParts.join(" · ")}</small>` : "";
    return `<article class="list-item"><div class="list-item-main"><div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:4px;"><span class="badge ${user.active && !user.suspended ? "badge-success" : "badge-danger"}">${user.active && !user.suspended ? "active" : "suspended"}</span><span class="pill">${escapeHtml(user.role)}</span>${courseBadges}</div><strong>${escapeHtml(user.loginId || user.uid)}</strong><p>${escapeHtml(user.name || "Unnamed")}</p>${contactLine}<small>Firebase UID: ${escapeHtml(user.uid)}</small></div><div class="list-item-actions">${user.role === "student" ? `<button class="button button-small" data-edit-user="${user.uid}">Edit access &amp; payment</button><button class="button button-secondary button-small" data-issue-code="${user.uid}">Issue referral code</button>` : ""}<button class="button button-secondary button-small" data-reset-user="${user.uid}" data-user-login="${escapeHtml(user.loginId || user.uid)}">Reset password</button>${user.uid !== session.user.uid ? `<button class="button ${user.suspended ? "button-success" : "button-danger"} button-small" data-toggle-user="${user.uid}" data-suspended="${user.suspended === true}">${user.suspended ? "Unsuspend" : "Suspend"}</button><button class="button button-danger button-small" data-delete-user="${user.uid}" data-user-login="${escapeHtml(user.loginId || user.uid)}">Remove</button>` : ""}</div></article>`;
  }).join("");

  container.querySelectorAll("[data-edit-user]").forEach((button) => button.addEventListener("click", () => {
    const target = usersByUid.get(button.dataset.editUser);
    if (target) openEditUserModal(target);
  }));

  container.querySelectorAll("[data-issue-code]").forEach((button) => button.addEventListener("click", async () => {
    setBusy(button, true, "Issuing…");
    try {
      const code = randomCode(20);
      const hash = await sha256(code);
      const privateRef = doc(db, "users", button.dataset.issueCode, "private", "referral");
      const previous = await getDoc(privateRef);
      const batch = writeBatch(db);
      if (previous.exists() && previous.data().code) {
        const oldHash = await sha256(previous.data().code);
        batch.delete(doc(db, "referralCodes", oldHash));
      }
      batch.set(privateRef, { code, used: false, issuedAt: serverTimestamp(), issuedBy: session.user.uid });
      batch.set(doc(db, "referralCodes", hash), { targetUid: button.dataset.issueCode, active: true, used: false, createdAt: serverTimestamp(), createdBy: session.user.uid });
      await batch.commit();
      prompt("Copy this one-time referral security code. It is now visible to the user in Account.", code);
    } catch (error) {
      showToast(error.message || "Code issue failed.", "error");
    } finally {
      setBusy(button, false);
    }
  }));

  container.querySelectorAll("[data-reset-user]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm(`Generate a new temporary password for ${button.dataset.userLogin}?`)) return;
    setBusy(button, true, "Resetting…");
    try {
      const result = await adminUserRequest("resetPassword", { uid: button.dataset.resetUser });
      openCredentialModal(result.credentials);
      showToast("Temporary password generated.", "success");
      await loadUsers();
    } catch (error) {
      showToast(error.message || "Password reset failed.", "error");
      setBusy(button, false);
    }
  }));

  container.querySelectorAll("[data-toggle-user]").forEach((button) => button.addEventListener("click", async () => {
    const suspended = button.dataset.suspended !== "true";
    const verb = suspended ? "suspend" : "restore";
    if (!confirm(`Are you sure you want to ${verb} this account?`)) return;
    setBusy(button, true, suspended ? "Suspending…" : "Restoring…");
    try {
      await adminUserRequest("setSuspended", { uid: button.dataset.toggleUser, suspended });
      showToast(suspended ? "User suspended." : "User restored.", "success");
      await loadUsers();
    } catch (error) {
      showToast(error.message || "Account status update failed.", "error");
      setBusy(button, false);
    }
  }));

  container.querySelectorAll("[data-delete-user]").forEach((button) => button.addEventListener("click", async () => {
    const label = button.dataset.userLogin || button.dataset.deleteUser;
    if (!confirm(`Permanently remove user "${label}"? This deletes their login account and profile and cannot be undone.`)) return;
    setBusy(button, true, "Removing…");
    try {
      await adminUserRequest("delete", { uid: button.dataset.deleteUser });
      showToast("User removed permanently.", "success");
      await loadUsers();
    } catch (error) {
      showToast(error.message || "User removal failed.", "error");
      setBusy(button, false);
    }
  }));
}

// Settings
async function loadSettings() {
  const snapshot = await getDoc(doc(db, "appSettings", "main"));
  const settings = snapshot.exists() ? snapshot.data() : {};
  document.getElementById("settingsSupportEmail").value = settings.supportEmail || "";
  document.getElementById("settingsAvailability").value = settings.supportAvailability || "";
  document.getElementById("settingsFeatureInfo").value = settings.featureInfo || "";
  document.getElementById("settingsTimetable").value = settings.timetableInfo || "";
  document.getElementById("settingsMaintenance").checked = settings.maintenanceMode === true;
}

document.getElementById("settingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("settingsStatus");
  try {
    await setDoc(doc(db, "appSettings", "main"), {
      appName: APP.name,
      supportEmail: document.getElementById("settingsSupportEmail").value.trim(),
      supportAvailability: document.getElementById("settingsAvailability").value.trim(),
      featureInfo: document.getElementById("settingsFeatureInfo").value.trim(),
      timetableInfo: document.getElementById("settingsTimetable").value.trim(),
      maintenanceMode: document.getElementById("settingsMaintenance").checked,
      driveRootFolderId: APP.driveRootFolderId,
      updatedAt: serverTimestamp(),
      updatedBy: session.user.uid
    }, { merge: true });
    setStatus(status, "Settings saved.", "success");
  } catch (error) {
    setStatus(status, error.message, "error");
  }
});

await syncRootFoldersFromDrive(false);
await Promise.allSettled([
  loadNotifications(),
  loadAnnouncements(),
  loadReferrals(),
  loadUsers(),
  loadSettings()
]);
