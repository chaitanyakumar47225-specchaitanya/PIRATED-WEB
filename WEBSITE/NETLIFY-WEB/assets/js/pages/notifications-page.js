import { requireSession } from "../shared/auth.js";
import {
  getReadNotificationIds,
  markNotificationRead,
  markNotificationsRead,
  subscribeRelevantNotifications
} from "../shared/notifications.js";
import { escapeHtml, formatDateTime, safeExternalUrl } from "../shared/utils.js";
import { fillUserUi, renderEmpty, setBusy, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const list = document.getElementById("notificationList");
const clearAllButton = document.getElementById("clearAllButton");
const showReadButton = document.getElementById("showReadButton");
let notifications = [];
let readIds = await getReadNotificationIds(session.user.uid);
let showRead = false;

function render() {
  const visible = notifications.filter((item) => showRead || !readIds.has(item.id));
  if (!visible.length) {
    renderEmpty(list, showRead ? "No notifications" : "No unread notifications", "New messages created by the administrator will appear here.");
    return;
  }
  list.innerHTML = visible.map((item) => {
    const read = readIds.has(item.id);
    const internalPage = typeof item.linkPage === "string" && /^\/?[a-z0-9-]+\.html(?:\?.*)?$/i.test(item.linkPage)
      ? `/${item.linkPage.replace(/^\/+/, "")}`
      : "";
    const link = safeExternalUrl(item.linkUrl) || internalPage;
    return `<article class="list-item">
      <div class="list-item-main"><div><span class="badge ${item.priority === "urgent" ? "badge-danger" : item.priority === "important" ? "badge-warning" : ""}">${escapeHtml(item.priority || "normal")}</span> ${read ? '<span class="pill">Read</span>' : '<span class="badge badge-success">New</span>'}</div><strong>${escapeHtml(item.title || "Notification")}</strong><p>${escapeHtml(item.message || "")}</p><small>${formatDateTime(item.createdAt)}</small></div>
      <div class="list-item-actions">${link ? `<a class="button button-secondary button-small" href="${escapeHtml(link)}">Open</a>` : ""}${read ? "" : `<button class="button button-small" type="button" data-read="${item.id}">Mark read</button>`}</div>
    </article>`;
  }).join("");
  list.querySelectorAll("[data-read]").forEach((button) => button.addEventListener("click", async () => {
    try {
      await markNotificationRead(session.user.uid, button.dataset.read);
      readIds.add(button.dataset.read);
      render();
    } catch (error) {
      console.error(error);
      showToast("Could not mark the notification as read.", "error");
    }
  }));
}

showReadButton.addEventListener("click", () => {
  showRead = !showRead;
  showReadButton.textContent = showRead ? "Hide read" : "Show read";
  render();
});

clearAllButton.addEventListener("click", async () => {
  const unread = notifications.filter((item) => !readIds.has(item.id));
  if (!unread.length) return;
  if (!confirm(`Mark all ${unread.length} unread notifications as read?`)) return;
  setBusy(clearAllButton, true, "Clearing…");
  try {
    await markNotificationsRead(session.user.uid, unread.map((item) => item.id));
    unread.forEach((item) => readIds.add(item.id));
    render();
    showToast("Notifications cleared.", "success");
  } catch (error) {
    console.error(error);
    showToast("Could not clear notifications.", "error");
  } finally {
    setBusy(clearAllButton, false);
  }
});

subscribeRelevantNotifications(session, (items) => {
  notifications = items;
  render();
}, (error) => {
  console.error(error);
  renderEmpty(list, "Notifications unavailable", "Please refresh the page or contact the administrator.");
});
