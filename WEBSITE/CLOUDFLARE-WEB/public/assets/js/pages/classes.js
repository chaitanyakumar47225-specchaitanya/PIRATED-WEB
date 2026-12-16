import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { getReadNotificationIds, subscribeRelevantNotifications } from "../shared/notifications.js";
import { escapeHtml, naturalCompare } from "../shared/utils.js";
import { fillUserUi, renderEmpty, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const folderGrid = document.getElementById("folderGrid");
const folderName = document.getElementById("courseFolderName");

function itemIcon(item) {
  if (item.itemType === "folder") return "DIR";
  const mime = String(item.mimeType || "").toLowerCase();
  if (mime === "application/pdf" || String(item.name || "").toLowerCase().endsWith(".pdf")) return "PDF";
  if (mime.startsWith("video/")) return "VID";
  return "FILE";
}

function renderRoot(items) {
  if (!items.length) {
    renderEmpty(folderGrid, "Synchronisation required", "The administrator must run Drive synchronisation again to create the exact folder index.");
    return;
  }

  const root = items.find((item) => item.itemType === "course-root");
  const displayName = root?.name || session.course;
  folderName.textContent = displayName;
  document.title = `${displayName} | PIRATED WEB`;

  let children = root
    ? items.filter((item) => item.itemType !== "course-root" && item.parentFolderId === (root?.driveFileId || item.parentFolderId || ""))
    : [];

  // Fallback if course-root ID did not match children's parentFolderId
  if (!children.length) {
    const nonRoot = items.filter((item) => item.itemType !== "course-root");
    const folderIds = new Set(nonRoot.filter((item) => item.itemType === "folder").map((item) => item.driveFileId));
    children = nonRoot.filter((item) => !folderIds.has(item.parentFolderId));
  }

  if (!children.length) {
    renderEmpty(folderGrid, "Empty course folder", "No subfolders or videos were indexed in this course yet. Run Drive synchronisation in Admin.");
    return;
  }

  const seenKeys = new Set();
  children = children.filter((item) => {
    const key = `${item.itemType || "file"}::${String(item.name || "").trim().toLowerCase()}`;
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  }).sort((a, b) => {
    const typeOrder = (a.itemType === "folder" ? 0 : 1) - (b.itemType === "folder" ? 0 : 1);
    return typeOrder || naturalCompare(a.name, b.name);
  });

  const cards = children.map((item) => {
    const href = item.itemType === "folder"
      ? `/subject.html?folder=${encodeURIComponent(item.driveFileId)}`
      : `/subject.html?folder=${encodeURIComponent((root?.driveFileId || item.parentFolderId || ""))}&open=${encodeURIComponent(item.driveFileId)}`;
    const description = item.itemType === "folder" ? "Open this Drive folder" : "Open this course file";
    return `
      <a class="action-card" href="${href}" aria-label="Open ${escapeHtml(item.name)}">
        <span class="action-symbol action-symbol-wide">${itemIcon(item)}</span>
        <span class="action-copy"><strong>${escapeHtml(item.name)}</strong><small>${description}</small></span>
        <span class="action-arrow">→</span>
      </a>`;
  });

  folderGrid.innerHTML = cards.join("");
}

try {
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", session.course)));
  renderRoot(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
} catch (error) {
  console.error(error);
  renderEmpty(folderGrid, "Course folders unavailable", "Refresh the page or ask the administrator to synchronise Google Drive.");
}

const readIds = await getReadNotificationIds(session.user.uid);
subscribeRelevantNotifications(session, (items) => {
  const unread = items.filter((item) => !readIds.has(item.id)).length;
  document.querySelectorAll("[data-notification-count]").forEach((badge) => {
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.hidden = unread === 0;
  });
});
