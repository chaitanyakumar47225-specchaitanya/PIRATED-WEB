import {
  Timestamp,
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
import { requireSession } from "../shared/auth.js";
import { scanDriveCourse } from "../shared/drive.js";
import {
  downloadJson,
  escapeHtml,
  formatDateTime,
  normalizeLoginId,
  randomCode,
  safeExternalUrl,
  setStatus,
  sha256
} from "../shared/utils.js";
import { fillUserUi, renderEmpty, setBusy, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession({ adminOnly: true });
if (!session) throw new Error("Administrator session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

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

  try {
    driveRecords = await scanDriveCourse({ course, onProgress: updateDriveProgress });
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

document.getElementById("exportDriveButton").addEventListener("click", async () => {
  const course = document.getElementById("driveCourse").value;
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", course)));
  downloadJson(`pirated-web-${course}-drive-index.json`, snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
});

// Tests

document.getElementById("testQuestions").value = JSON.stringify([
  { id: "q1", text: "Example question", options: ["Option A", "Option B", "Option C", "Option D"], correctIndex: 0, marks: 4, explanation: "Explain the answer here." }
], null, 2);

document.getElementById("testForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("testStatus");
  try {
    const rawQuestions = JSON.parse(document.getElementById("testQuestions").value);
    if (!Array.isArray(rawQuestions) || !rawQuestions.length) throw new Error("Questions JSON must be a non-empty array.");
    const ids = new Set();
    rawQuestions.forEach((question, index) => {
      if (!question.id || ids.has(question.id)) throw new Error(`Question ${index + 1} needs a unique id.`);
      ids.add(question.id);
      if (!question.text || !Array.isArray(question.options) || question.options.length < 2) throw new Error(`Question ${index + 1} is incomplete.`);
      if (!Number.isInteger(question.correctIndex) || question.correctIndex < 0 || question.correctIndex >= question.options.length) throw new Error(`Question ${index + 1} has an invalid correctIndex.`);
    });
    const publicQuestions = rawQuestions.map(({ id, text, options, marks = 1 }) => ({ id, text, options, marks: Number(marks) }));
    const correctAnswers = Object.fromEntries(rawQuestions.map((question) => [question.id, {
      correctIndex: Number(question.correctIndex),
      explanation: question.explanation || "",
      marks: Number(question.marks || 1)
    }]));
    const totalMarks = publicQuestions.reduce((sum, question) => sum + question.marks, 0);
    const testRef = doc(collection(db, "tests"));
    const keyRef = doc(db, "testKeys", testRef.id);
    const startDate = new Date(document.getElementById("testStart").value);
    const endDate = new Date(document.getElementById("testEnd").value);
    if (!(startDate < endDate)) throw new Error("End time must be later than start time.");
    const batch = writeBatch(db);
    batch.set(testRef, {
      title: document.getElementById("testName").value.trim(),
      course: document.getElementById("testCourse").value,
      subject: document.getElementById("testSubject").value.trim(),
      durationMinutes: Number(document.getElementById("testDuration").value),
      startAt: Timestamp.fromDate(startDate),
      endAt: Timestamp.fromDate(endDate),
      questions: publicQuestions,
      totalMarks,
      published: document.getElementById("testPublished").checked,
      questionPdfUrl: safeExternalUrl(document.getElementById("questionPdfUrl").value),
      solutionPdfUrl: safeExternalUrl(document.getElementById("solutionPdfUrl").value),
      createdBy: session.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.set(keyRef, { testId: testRef.id, correctAnswers, createdBy: session.user.uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await batch.commit();
    event.currentTarget.reset();
    setStatus(status, "Test created securely. Correct answers are in testKeys.", "success");
    await loadTests();
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "Test creation failed.", "error");
  }
});

async function loadTests() {
  const container = document.getElementById("adminTestList");
  const snapshot = await getDocs(collection(db, "tests"));
  const tests = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).sort((a, b) => (b.startAt?.toMillis?.() || 0) - (a.startAt?.toMillis?.() || 0));
  if (!tests.length) return renderEmpty(container, "No tests", "Created tests appear here.");
  container.innerHTML = tests.map((test) => `<article class="list-item"><div class="list-item-main"><div><span class="badge ${test.published ? "badge-success" : ""}">${test.published ? "published" : "draft"}</span><span class="pill">${escapeHtml(test.course)}</span></div><strong>${escapeHtml(test.title)}</strong><p>${escapeHtml(test.subject)} · ${test.totalMarks} marks</p><small>${formatDateTime(test.startAt)}</small></div><div class="list-item-actions"><button class="button button-secondary button-small" data-toggle-test="${test.id}" data-published="${test.published === true}">${test.published ? "Unpublish" : "Publish"}</button><button class="button button-danger button-small" data-delete-test="${test.id}">Delete</button></div></article>`).join("");
  container.querySelectorAll("[data-toggle-test]").forEach((button) => button.addEventListener("click", async () => {
    await updateDoc(doc(db, "tests", button.dataset.toggleTest), { published: button.dataset.published !== "true", updatedAt: serverTimestamp() });
    await loadTests();
  }));
  container.querySelectorAll("[data-delete-test]").forEach((button) => button.addEventListener("click", async () => {
    if (!confirm("Delete this test and its answer key? Existing attempts are retained for audit.")) return;
    const batch = writeBatch(db);
    batch.delete(doc(db, "tests", button.dataset.deleteTest));
    batch.delete(doc(db, "testKeys", button.dataset.deleteTest));
    await batch.commit();
    await loadTests();
  }));
}

// Grading

document.getElementById("refreshAttempts").addEventListener("click", loadAttempts);
async function loadAttempts() {
  const container = document.getElementById("attemptList");
  const snapshot = await getDocs(collection(db, "testAttempts"));
  const attempts = snapshot.docs.map((item) => ({ id: item.id, ...item.data() })).filter((item) => item.status === "submitted").sort((a, b) => (b.submittedAt?.toMillis?.() || 0) - (a.submittedAt?.toMillis?.() || 0));
  if (!attempts.length) return renderEmpty(container, "No ungraded attempts", "Submitted attempts appear here.");
  container.innerHTML = attempts.map((attempt) => `<article class="list-item"><div class="list-item-main"><strong>${escapeHtml(attempt.userLoginId || attempt.userUid)}</strong><p>Test: ${escapeHtml(attempt.testId)} · ${escapeHtml(attempt.course)}</p><small>${formatDateTime(attempt.submittedAt)}</small></div><button class="button button-small" data-grade-attempt="${attempt.id}">Grade</button></article>`).join("");
  container.querySelectorAll("[data-grade-attempt]").forEach((button) => button.addEventListener("click", async () => {
    setBusy(button, true, "Grading…");
    try {
      await gradeAttempt(button.dataset.gradeAttempt);
      showToast("Attempt graded.", "success");
      await loadAttempts();
    } catch (error) {
      console.error(error);
      showToast(error.message || "Grading failed.", "error");
      setBusy(button, false);
    }
  }));
}

async function gradeAttempt(attemptId) {
  const attemptRef = doc(db, "testAttempts", attemptId);
  const attemptSnapshot = await getDoc(attemptRef);
  if (!attemptSnapshot.exists()) throw new Error("Attempt not found.");
  const attempt = attemptSnapshot.data();
  const [testSnapshot, keySnapshot] = await Promise.all([
    getDoc(doc(db, "tests", attempt.testId)),
    getDoc(doc(db, "testKeys", attempt.testId))
  ]);
  if (!testSnapshot.exists() || !keySnapshot.exists()) throw new Error("Test or answer key missing.");
  const test = testSnapshot.data();
  const keys = keySnapshot.data().correctAnswers || {};
  let score = 0;
  const analysis = (test.questions || []).map((question) => {
    const selectedIndex = attempt.responses?.[question.id] ?? null;
    const key = keys[question.id] || {};
    const correct = selectedIndex === key.correctIndex;
    if (correct) score += Number(key.marks || question.marks || 1);
    return {
      questionId: question.id,
      text: question.text,
      selectedIndex,
      selectedText: selectedIndex === null ? "Not answered" : question.options?.[selectedIndex] ?? "Unknown option",
      correctIndex: key.correctIndex,
      correctText: question.options?.[key.correctIndex] ?? "",
      correct,
      marksAwarded: correct ? Number(key.marks || question.marks || 1) : 0,
      explanation: key.explanation || ""
    };
  });
  const totalMarks = Number(test.totalMarks || 0);
  await updateDoc(attemptRef, {
    status: "graded",
    score,
    totalMarks,
    percentage: totalMarks ? (score / totalMarks) * 100 : 0,
    analysis,
    gradedBy: session.user.uid,
    gradedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}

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
const userCourse = document.getElementById("userCourse");
const userCourseHelp = document.getElementById("userCourseHelp");
const credentialModal = document.getElementById("credentialModal");
let visibleCredentials = null;

function syncUserCourseOptions() {
  const admin = userRole.value === "admin";
  if (admin) {
    userCourse.innerHTML = '<option value="admin_11x12_pcm">Both Class 11 and Class 12</option>';
    userCourseHelp.textContent = "Administrators can select either course after signing in.";
  } else {
    const previous = ["11_pcm", "12_pcm"].includes(userCourse.value) ? userCourse.value : "11_pcm";
    userCourse.innerHTML = '<option value="11_pcm">Class 11 PCM</option><option value="12_pcm">Class 12 PCM</option>';
    userCourse.value = previous;
    userCourseHelp.textContent = "Students receive access only to their selected course.";
  }
}

userRole.addEventListener("change", syncUserCourseOptions);
syncUserCourseOptions();

async function adminUserRequest(action, payload = {}) {
  const idToken = await session.user.getIdToken(true);
  const response = await fetch("/.netlify/functions/admin-users", {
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
  if (course === "11_pcm") return "Class 11 PCM";
  if (course === "12_pcm") return "Class 12 PCM";
  if (course === "admin_11x12_pcm") return "Both courses";
  return course || "Unassigned";
}

function openCredentialModal(credentials) {
  visibleCredentials = credentials;
  document.getElementById("credentialLoginId").textContent = credentials.loginId || "—";
  document.getElementById("credentialPassword").textContent = credentials.temporaryPassword || "—";
  document.getElementById("credentialName").textContent = credentials.name || "—";
  document.getElementById("credentialRoleCourse").textContent = `${credentials.role === "admin" ? "Administrator" : "Student"} · ${courseDisplay(credentials.course)}`;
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
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !credentialModal.hidden) closeCredentialModal();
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
  setBusy(button, true, "Generating…");
  setStatus(status);
  try {
    const result = await adminUserRequest("create", {
      name: document.getElementById("userName").value.trim(),
      role: userRole.value,
      course: userCourse.value
    });
    userForm.reset();
    syncUserCourseOptions();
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

document.getElementById("refreshUsers").addEventListener("click", loadUsers);
async function loadUsers() {
  const container = document.getElementById("adminUserList");
  const snapshot = await getDocs(collection(db, "users"));
  const users = snapshot.docs.map((item) => ({ uid: item.id, ...item.data() })).sort((a, b) => String(a.loginId).localeCompare(String(b.loginId), undefined, { numeric: true }));
  if (!users.length) return renderEmpty(container, "No user profiles", "Create the first student account above.");
  container.innerHTML = users.map((user) => `<article class="list-item"><div class="list-item-main"><div><span class="badge ${user.active && !user.suspended ? "badge-success" : "badge-danger"}">${user.active && !user.suspended ? "active" : "suspended"}</span><span class="pill">${escapeHtml(user.role)}</span></div><strong>${escapeHtml(user.loginId || user.uid)}</strong><p>${escapeHtml(user.name || "Unnamed")} · ${escapeHtml(courseDisplay(user.course))}</p><small>Firebase UID: ${escapeHtml(user.uid)}</small></div><div class="list-item-actions">${user.role === "student" ? `<button class="button button-secondary button-small" data-issue-code="${user.uid}">Issue referral code</button>` : ""}<button class="button button-secondary button-small" data-reset-user="${user.uid}" data-user-login="${escapeHtml(user.loginId || user.uid)}">Reset password</button>${user.uid !== session.user.uid ? `<button class="button ${user.suspended ? "button-success" : "button-danger"} button-small" data-toggle-user="${user.uid}" data-suspended="${user.suspended === true}">${user.suspended ? "Unsuspend" : "Suspend"}</button>` : ""}</div></article>`).join("");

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
      prompt("Copy this one-time referral security code. It is also visible to the target user in Account.", code);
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

await Promise.allSettled([
  loadNotifications(),
  loadAnnouncements(),
  loadTests(),
  loadAttempts(),
  loadReferrals(),
  loadUsers(),
  loadSettings()
]);
