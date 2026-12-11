import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { createDriveTicket, isPdfFile, isVideoFile } from "../shared/drive.js";
import { escapeHtml, formatDate, naturalCompare } from "../shared/utils.js";
import { fillUserUi, renderEmpty, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const list = document.getElementById("archiveList");
const searchInput = document.getElementById("archiveSearch");
const resourceSelect = document.getElementById("archiveResource");
let files = [];

function render() {
  const search = searchInput.value.trim().toLowerCase();
  const resource = resourceSelect.value;
  const visible = files.filter((file) => {
    const haystack = [file.name, ...(file.path || [])].join(" ").toLowerCase();
    return (!search || haystack.includes(search)) && (!resource || file.resourceType === resource);
  });
  if (!visible.length) {
    renderEmpty(list, "No matching files", "Change the filters or synchronise the course after new Drive files are added.");
    return;
  }
  list.innerHTML = visible.map((file) => {
    const pdf = isPdfFile(file);
    const video = isVideoFile(file);
    const label = video ? "Video" : pdf ? "PDF" : "File";
    return `
      <article class="list-item">
        <div class="list-item-main">
          <div><span class="badge">${label}</span></div>
          <strong>${escapeHtml(file.name)}</strong>
          <p>${escapeHtml((file.path || []).join(" / "))}</p>
          <small>${formatDate(file.modifiedTime || file.createdTime)}</small>
        </div>
        <div class="list-item-actions">
          <button class="button button-secondary button-small" type="button" data-open-id="${escapeHtml(file.driveFileId)}">${video ? "Play video" : "Preview"}</button>
          ${pdf ? `<button class="button button-small" type="button" data-download-id="${escapeHtml(file.driveFileId)}">Download PDF</button>` : ""}
        </div>
      </article>`;
  }).join("");

  list.querySelectorAll("[data-open-id]").forEach((button) => button.addEventListener("click", async () => {
    const file = visible.find((item) => item.driveFileId === button.dataset.openId);
    if (!file) return;
    button.disabled = true;
    try {
      const url = await createDriveTicket(file, session.course, "inline");
      window.open(url, "_blank", "noopener");
    } catch (error) {
      console.error(error);
      showToast(error.message || "The file could not be opened.", "error");
    } finally {
      button.disabled = false;
    }
  }));

  list.querySelectorAll("[data-download-id]").forEach((button) => button.addEventListener("click", async () => {
    const file = visible.find((item) => item.driveFileId === button.dataset.downloadId);
    if (!file) return;
    button.disabled = true;
    try {
      const url = await createDriveTicket(file, session.course, "download");
      window.location.assign(url);
    } catch (error) {
      console.error(error);
      showToast(error.message || "The PDF could not be downloaded.", "error");
    } finally {
      button.disabled = false;
    }
  }));
}

searchInput.addEventListener("input", render);
resourceSelect.addEventListener("change", render);

try {
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", session.course)));
  files = snapshot.docs
    .map((item) => ({ id: item.id, ...item.data() }))
    .filter((item) => item.itemType === "file")
    .sort((a, b) => {
      const timeA = new Date(a.modifiedTime || a.createdTime || 0).getTime();
      const timeB = new Date(b.modifiedTime || b.createdTime || 0).getTime();
      return timeB - timeA || naturalCompare(a.name, b.name);
    });
  render();
} catch (error) {
  console.error(error);
  renderEmpty(list, "Archive unavailable", "Please refresh the page or contact the administrator.");
}
