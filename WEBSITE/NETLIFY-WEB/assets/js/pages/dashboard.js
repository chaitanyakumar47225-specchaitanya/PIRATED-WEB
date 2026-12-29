import { formatMediaTime } from "../shared/video.js";
import { isVideoFile } from "../shared/drive.js";
import { ENCODED_SPEED_MULTIPLIER, computeVideoStats, formatBacklogHours, getBacklogAlarmTier, getInitialProgressMap } from "../shared/progress.js?v=8.17.4";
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
    const tier = getBacklogAlarmTier(stats.backlogSeconds, "overall");
    backlogEl.style.color = tier.color;
    const backlogCard = document.getElementById("dashBacklogCard");
    const alarmBadge = document.getElementById("dashBacklogAlarmBadge");
    if (backlogCard) {
      backlogCard.classList.remove("backlog-tier-cleared", "backlog-tier-low", "backlog-tier-moderate", "backlog-tier-high", "backlog-tier-severe", "backlog-tier-critical");
      backlogCard.classList.add(`backlog-tier-${tier.key}`);
    }
    if (alarmBadge) {
      alarmBadge.textContent = tier.label;
      alarmBadge.style.color = tier.color;
      alarmBadge.hidden = false;
    }
    if (barEl && tier.level >= 4) {
      barEl.style.background = `linear-gradient(90deg, ${tier.color}, #f97316)`;
    }
    document.body.classList.toggle("backlog-critical-glow", tier.key === "critical");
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
