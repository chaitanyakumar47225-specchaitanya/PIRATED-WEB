import { formatMediaTime } from "../shared/video.js";
import { isVideoFile } from "../shared/drive.js";
import { ENCODED_SPEED_MULTIPLIER, computeVideoStats, formatBacklogHours, getInitialProgressMap } from "../shared/progress.js";
import { collection, doc, getDoc, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import {
  courseLabel,
  requireSession,
  setSelectedCourse
} from "../shared/auth.js";
import { subscribeRelevantNotifications, getReadNotificationIds } from "../shared/notifications.js";
import { escapeHtml, formatDate, formatDateTime } from "../shared/utils.js";
import { fillUserUi, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const switcherWrap = document.getElementById("courseSwitcherWrap");
const switcherButtons = document.getElementById("courseSwitcherButtons");
const availableCourses = session.allowedCourses || [session.course];
if (switcherWrap && switcherButtons && availableCourses.length > 1) {
  switcherWrap.hidden = false;
  switcherButtons.innerHTML = availableCourses.map((cid) => {
    const active = cid === session.course;
    return `<button class="segment-button${active ? " active" : ""}" type="button" data-course-choice="${escapeHtml(cid)}" aria-pressed="${active}">${escapeHtml(courseLabel(cid))}</button>`;
  }).join("");
  const buttons = Array.from(switcherButtons.querySelectorAll("[data-course-choice]"));
  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      const nextCourse = button.dataset.courseChoice;
      if (!nextCourse || nextCourse === session.course) return;
      buttons.forEach((item) => { item.disabled = true; });
      setSelectedCourse(nextCourse);
      location.reload();
    });
  });
}

const settingsSnapshot = await getDoc(doc(db, "appSettings", "main"));
const settings = settingsSnapshot.exists() ? settingsSnapshot.data() : {};
const supportEmail = settings.supportEmail || "support@example.com";
document.getElementById("supportEmail").textContent = supportEmail;
document.getElementById("supportEmail").href = `mailto:${supportEmail}`;
document.getElementById("supportAvailability").textContent = settings.supportAvailability || "Contact the administrator for support hours.";
document.getElementById("featureInfo").textContent = settings.featureInfo || "No feature message has been published.";
document.getElementById("timetableInfo").textContent = settings.timetableInfo || "No timetable has been published.";

if (session.profile.validityEndDate) {
  const endDate = session.profile.validityEndDate.toDate?.() || new Date(session.profile.validityEndDate);
  const days = Math.max(0, Math.ceil((endDate - new Date()) / 86400000));
  document.getElementById("validityValue").textContent = String(days);
  document.getElementById("validityText").textContent = `days left · valid until ${formatDate(endDate)}`;
}

let readIds = await getReadNotificationIds(session.user.uid);
subscribeRelevantNotifications(session, (items) => {
  const unread = items.filter((item) => !readIds.has(item.id)).length;
  document.querySelectorAll("[data-notification-count]").forEach((badge) => {
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.hidden = unread === 0;
  });
}, (error) => {
  console.error(error);
  showToast("Notifications are temporarily unavailable. Please try again later.", "error");
});


async function loadAnnouncements() {
  const container = document.getElementById("announcementList");
  try {
    const announcements = new Map();
    const allSnapshot = await getDocs(query(collection(db, "announcements"), where("audience", "==", "all"), where("active", "==", true)));
    allSnapshot.forEach((item) => announcements.set(item.id, { id: item.id, ...item.data() }));
    const courseSnapshot = await getDocs(query(collection(db, "announcements"), where("courses", "array-contains", session.course), where("active", "==", true)));
    courseSnapshot.forEach((item) => announcements.set(item.id, { id: item.id, ...item.data() }));
    const items = Array.from(announcements.values())
      .filter((item) => item.active !== false)
      .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
      .slice(0, 5);
    if (!items.length) {
      container.innerHTML = '<div class="empty-state"><div class="empty-icon">○</div><h3>No announcements</h3><p>Administrator announcements will appear here.</p></div>';
      return;
    }
    container.innerHTML = items.map((item) => `<article class="list-item"><div class="list-item-main"><strong>${escapeHtml(item.title || "Announcement")}</strong><p>${escapeHtml(item.message || "")}</p><small>${formatDateTime(item.createdAt)}</small></div></article>`).join("");
  } catch (error) {
    console.error(error);
    container.innerHTML = '<div class="empty-state"><h3>Announcements are unavailable</h3><p>Please refresh the page or contact the administrator.</p></div>';
  }
}

loadAnnouncements();


async function loadCourseProgressAndBacklog() {
  const countEl = document.getElementById("dashCompletedCount");
  const pctEl = document.getElementById("dashCompletedPercent");
  const barEl = document.getElementById("dashProgressBar");
  const backlogEl = document.getElementById("dashBacklogHours");
  const speedsEl = document.getElementById("dashBacklogSpeeds");
  const watchedEl = document.getElementById("dashWatchedHours");
  const noteEl = document.getElementById("dashBacklogNote");
  if (!countEl || !backlogEl) return;

  try {
    const progressMap = getInitialProgressMap(session);
    const snap = await getDocs(query(collection(db, "courseContent"), where("course", "==", session.course)));
    const videos = [];
    snap.forEach((docSnap) => {
      const item = docSnap.data();
      if (item.itemType !== "folder" && item.itemType !== "course-root" && isVideoFile(item)) {
        videos.push(item);
      }
    });

    const stats = computeVideoStats(videos, progressMap);
    countEl.textContent = `${stats.completedVideos} / ${stats.totalVideos}`;
    pctEl.textContent = `${stats.percentComplete}% completed (${stats.remainingVideos} left)`;
    if (barEl) barEl.style.width = `${stats.percentComplete}%`;

    backlogEl.textContent = stats.backlogSeconds < 60 ? "0m" : formatBacklogHours(stats.backlogSeconds);
    if (stats.backlogSeconds < 60) {
      speedsEl.textContent = "All caught up!";
    } else {
      const at15 = formatBacklogHours(stats.backlogSeconds / 1.5);
      const at2 = formatBacklogHours(stats.backlogSeconds / 2);
      speedsEl.textContent = `${at15} at 1.5× · ${at2} at 2×`;
    }

    watchedEl.textContent = formatBacklogHours(stats.watchedSeconds);
    noteEl.textContent = stats.estimatedCount > 0
      ? `of ${formatBacklogHours(stats.totalDurationSeconds)} total (est. until Admin Drive Sync)`
      : `of ${formatBacklogHours(stats.totalDurationSeconds)} total · Cloud synced`;
  } catch (err) {
    console.warn("Could not calculate course progress/backlog:", err);
    if (pctEl) pctEl.textContent = "Progress unavailable";
  }
}
void loadCourseProgressAndBacklog();

function loadContinueWatching() {
  const section = document.getElementById("continueWatchingSection");
  if (!section) return;
  try {
    const localRaw = localStorage.getItem("pw_last_watched");
    const localItem = localRaw ? JSON.parse(localRaw) : null;
    const cloudItem = session.profile?.lastWatched || null;
    const item = (cloudItem && Number(cloudItem.updatedAt || 0) > Number(localItem?.updatedAt || 0))
      ? cloudItem
      : (localItem || cloudItem);
    if (!item) return;
    if (!item || !item.fileId || !item.title) return;
    if (session.course !== item.course && session.profile.role !== "admin") return;

    document.getElementById("continueSubject").textContent = item.subject || "Lecture";
    document.getElementById("continueTitle").textContent = item.title;
    const duration = Number(item.duration || 1);
    const time = Number(item.time || 0);
    const progress = Math.min(100, Math.max(0, Math.round((time / duration) * 100)));
    document.getElementById("continueProgressBar").style.width = `${progress}%`;
    document.getElementById("continueTimeText").textContent = `${formatMediaTime(time * ENCODED_SPEED_MULTIPLIER)} of ${formatMediaTime(duration * ENCODED_SPEED_MULTIPLIER)} (${progress}% completed)`;

    const resumeBtn = document.getElementById("continueResumeButton");
    resumeBtn.href = `/subject.html?folder=${encodeURIComponent(item.parentFolderId || "")}&open=${encodeURIComponent(item.fileId)}&resume=${time}`;
    section.hidden = false;
  } catch (err) {
    console.warn("Could not load continue watching progress:", err);
  }
}
loadContinueWatching();
