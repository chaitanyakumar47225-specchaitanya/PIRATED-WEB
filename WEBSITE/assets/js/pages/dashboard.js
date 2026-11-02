import { collection, doc, getDoc, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import {
  requireSession,
  setAdminSelectedCourse
} from "../shared/auth.js";
import { subscribeRelevantNotifications, getReadNotificationIds } from "../shared/notifications.js";
import { escapeHtml, formatDate, formatDateTime } from "../shared/utils.js";
import { fillUserUi, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

if (session.profile.role === "admin") {
  const buttons = Array.from(document.querySelectorAll("[data-admin-course]"));
  buttons.forEach((button) => {
    const active = button.dataset.adminCourse === session.course;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    button.addEventListener("click", () => {
      const nextCourse = button.dataset.adminCourse;
      if (!nextCourse || nextCourse === session.course) return;
      buttons.forEach((item) => { item.disabled = true; });
      setAdminSelectedCourse(nextCourse);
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
