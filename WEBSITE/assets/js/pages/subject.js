import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { createDriveTicket, createDriveTicketInfo, isPdfFile, isVideoFile } from "../shared/drive.js";
import { formatBytes } from "../shared/video-cache.js";
import {
  clampVideoPlaybackRate,
  formatMediaTime,
  nextVideoTime
} from "../shared/video.js";
import { escapeHtml, naturalCompare } from "../shared/utils.js";
import { fillUserUi, renderEmpty, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const params = new URLSearchParams(window.location.search);
const requestedFolderId = params.get("folder") || "";
const requestedOpenId = params.get("open") || "";
const content = document.getElementById("folderContents");
const title = document.getElementById("folderTitle");
const courseLabel = document.getElementById("folderCourse");
const breadcrumb = document.getElementById("folderBreadcrumb");
const backButton = document.getElementById("folderBackButton");
const viewerModal = document.getElementById("viewerModal");
const iframeStage = document.getElementById("iframeStage");
const viewerFrame = document.getElementById("viewerFrame");
const viewerVideo = document.getElementById("viewerVideo");
const videoPlayerShell = document.getElementById("videoPlayerShell");
const videoBack10 = document.getElementById("videoBack10");
const videoForward10 = document.getElementById("videoForward10");
const videoSpeed = document.getElementById("videoSpeed");
const videoTime = document.getElementById("videoTime");
const videoQuickControls = document.getElementById("videoQuickControls");
const videoCacheStatus = document.getElementById("videoCacheStatus");
const videoWifiPrompt = document.getElementById("videoWifiPrompt");
const viewerStatus = document.getElementById("viewerStatus");
const viewerOpenLink = document.getElementById("viewerOpenLink");
const playerModeSwitch = document.getElementById("playerModeSwitch");
const modeDirectBtn = document.getElementById("modeDirectBtn");
const modeAdaptiveBtn = document.getElementById("modeAdaptiveBtn");

let viewerRequestId = 0;
let allItems = [];
let currentFolder = null;
let itemById = new Map();
let activeVideoState = null;
let currentViewingFile = null;
let isPlayerLocked = false;
let lastSaveProgressTime = 0;
let streamWatchdogTimer = null;

function clearWatchdog() {
  if (streamWatchdogTimer) {
    clearTimeout(streamWatchdogTimer);
    streamWatchdogTimer = null;
  }
}

function updateVideoTime() {
  videoTime.textContent = `${formatMediaTime(viewerVideo.currentTime)} / ${formatMediaTime(viewerVideo.duration)}`;
}

function seekVideo(deltaSeconds) {
  viewerVideo.currentTime = nextVideoTime(viewerVideo.currentTime, viewerVideo.duration, deltaSeconds);
  updateVideoTime();
}

function applyVideoSpeed(value) {
  const rate = clampVideoPlaybackRate(value);
  viewerVideo.playbackRate = rate;
  videoSpeed.value = String(rate);
}

function resetVideoControls() {
  applyVideoSpeed(1);
  videoTime.textContent = "0:00 / 0:00";
  viewerVideo.hidden = true;
  videoQuickControls.hidden = true;
  videoCacheStatus.hidden = true;
  videoWifiPrompt.hidden = true;
}

function setModeButtons(mode) {
  modeDirectBtn.classList.toggle("active", mode === "direct");
  modeAdaptiveBtn.classList.toggle("active", mode === "adaptive");
}

function closeViewerMedia() {
  clearWatchdog();
  activeVideoState = null;
  iframeStage.hidden = true;
  viewerFrame.src = "about:blank";
  viewerVideo.pause();
  viewerVideo.removeAttribute("src");
  viewerVideo.load();
  videoPlayerShell.hidden = true;
  playerModeSwitch.hidden = true;
  resetVideoControls();
  viewerOpenLink.hidden = true;
  viewerOpenLink.removeAttribute("href");
  const comp = document.getElementById("companionMaterials");
  if (comp) comp.hidden = true;
}

function closeViewer() {
  viewerRequestId += 1;
  viewerModal.hidden = true;
  document.body.classList.remove("modal-open");
  viewerStatus.textContent = "";
  closeViewerMedia();
}

function switchToAdaptivePlayer(file, requestId, message = "Playing via Google Drive Adaptive Player (auto quality).") {
  if (requestId !== viewerRequestId || !file) return;
  clearWatchdog();
  viewerVideo.pause();
  viewerVideo.removeAttribute("src");
  viewerVideo.load();
  videoPlayerShell.hidden = true;
  setModeButtons("adaptive");

  const previewUrl = activeVideoState?.previewUrl
    || `https://drive.google.com/file/d/${encodeURIComponent(file.driveFileId)}/preview`;
  viewerFrame.src = previewUrl;
  iframeStage.hidden = false;
  viewerStatus.textContent = message;
}

async function startDirectVideoStream(file, requestId) {
  if (requestId !== viewerRequestId) return;
  clearWatchdog();
  iframeStage.hidden = true;
  viewerFrame.src = "about:blank";
  videoPlayerShell.hidden = false;
  setModeButtons("direct");
  viewerStatus.textContent = "Connecting to secure video stream…";

  const state = {
    requestId,
    file,
    previewUrl: `https://drive.google.com/file/d/${encodeURIComponent(file.driveFileId)}/preview`,
    fallbackTriggered: false
  };
  activeVideoState = state;

  try {
    const ticket = await createDriveTicketInfo(file, session.course, "inline");
    if (requestId !== viewerRequestId || activeVideoState !== state) return;
    if (ticket.previewUrl) state.previewUrl = ticket.previewUrl;

    viewerVideo.src = ticket.url;
    viewerVideo.hidden = false;
    videoQuickControls.hidden = false;
    viewerStatus.textContent = "Streaming video…";

    // Auto-switch to Adaptive Player if Google Drive blocks CORS/alt=media or stalls > 5s
    streamWatchdogTimer = setTimeout(() => {
      if (activeVideoState === state && !state.fallbackTriggered && viewerVideo.readyState < 1) {
        state.fallbackTriggered = true;
        switchToAdaptivePlayer(file, requestId, "Switched to Google Drive Adaptive Player for smoother playback.");
      }
    }, 5000);

    void viewerVideo.play().catch(() => {});
  } catch (error) {
    console.error(error);
    if (requestId !== viewerRequestId) return;
    state.fallbackTriggered = true;
    switchToAdaptivePlayer(file, requestId);
  }
}

function renderCompanionMaterials(file) {
  const container = document.getElementById("companionMaterials");
  const list = document.getElementById("companionList");
  if (!container || !list) return;

  const pdfs = allItems.filter((item) => isPdfFile(item) && item.parentFolderId === file.parentFolderId);
  if (!pdfs.length) {
    container.hidden = true;
    list.innerHTML = "";
    return;
  }

  container.hidden = false;
  list.innerHTML = pdfs.map((pdf) => `
    <article class="list-item">
      <div class="list-item-main">
        <div><span class="badge badge-success">Notes / DPP</span></div>
        <strong>${escapeHtml(pdf.name)}</strong>
        <small>${formatBytes(pdf.size || 0)}</small>
      </div>
      <div class="list-item-actions">
        <button class="button button-secondary button-small" type="button" data-preview-pdf="${escapeHtml(pdf.driveFileId)}">Preview Notes</button>
        <button class="button button-small" type="button" data-download-pdf="${escapeHtml(pdf.driveFileId)}">Download PDF</button>
      </div>
    </article>`).join("");

  list.querySelectorAll("[data-preview-pdf]").forEach((button) => button.addEventListener("click", () => {
    const pdfItem = itemById.get(button.dataset.previewPdf);
    if (pdfItem) void showViewer(pdfItem);
  }));

  list.querySelectorAll("[data-download-pdf]").forEach((button) => button.addEventListener("click", async () => {
    const pdfItem = itemById.get(button.dataset.downloadPdf);
    if (!pdfItem) return;
    try {
      const url = await createDriveTicket(pdfItem, session.course, "download");
      window.location.assign(url);
    } catch (err) {
      showToast("Download failed.", "error");
    }
  }));
}

async function showViewer(file) {
  const requestId = ++viewerRequestId;
  currentViewingFile = file;
  closeViewerMedia();
  if (requestId !== viewerRequestId) return;

  document.getElementById("viewerTitle").textContent = file.name;
  viewerStatus.textContent = "Preparing secure access…";
  viewerModal.hidden = false;
  document.body.classList.add("modal-open");
  renderCompanionMaterials(file);

  try {
    if (isVideoFile(file)) {
      playerModeSwitch.hidden = false;
      await startDirectVideoStream(file, requestId);
      return;
    }

    const previewUrl = `https://drive.google.com/file/d/${encodeURIComponent(file.driveFileId)}/preview`;
    viewerFrame.src = previewUrl;
    iframeStage.hidden = false;
    viewerStatus.textContent = "Secure preview ready.";

    if (isPdfFile(file)) {
      const downloadUrl = await createDriveTicket(file, session.course, "download");
      if (requestId !== viewerRequestId) return;
      viewerOpenLink.href = downloadUrl;
      viewerOpenLink.hidden = false;
    }
  } catch (error) {
    console.error(error);
    if (requestId !== viewerRequestId) return;
    viewerStatus.textContent = error.message || "Preview unavailable.";
    showToast(error.message || "Preview unavailable.", "error");
  }
}

function itemLabel(item) {
  if (item.itemType === "folder") return "Folder";
  if (isVideoFile(item)) return "Video";
  if (isPdfFile(item)) return "PDF";
  return "File";
}

function ancestors(folder) {
  const result = [];
  let cursor = folder;
  const visited = new Set();
  while (cursor && !visited.has(cursor.driveFileId)) {
    visited.add(cursor.driveFileId);
    result.unshift(cursor);
    cursor = cursor.parentFolderId ? itemById.get(cursor.parentFolderId) : null;
  }
  return result;
}

function renderBreadcrumb(folder) {
  breadcrumb.innerHTML = ancestors(folder).map((item, index, list) => {
    const current = index === list.length - 1;
    return current
      ? `<span aria-current="page">${escapeHtml(item.name)}</span>`
      : `<a href="/subject.html?folder=${encodeURIComponent(item.driveFileId)}">${escapeHtml(item.name)}</a>`;
  }).join('<span class="breadcrumb-separator" aria-hidden="true">/</span>');
}

function renderFolder(folder) {
  currentFolder = folder;
  title.textContent = folder.name;
  courseLabel.textContent = session.course === "11_pcm" ? "Class 11 PCM" : "Class 12 PCM";
  document.title = `${folder.name} | PIRATED WEB`;
  renderBreadcrumb(folder);

  backButton.dataset.back = folder.parentFolderId
    ? `/subject.html?folder=${encodeURIComponent(folder.parentFolderId)}`
    : "/classes.html";

  const children = allItems
    .filter((item) => item.parentFolderId === folder.driveFileId)
    .sort((a, b) => {
      const typeOrder = (a.itemType === "folder" ? 0 : 1) - (b.itemType === "folder" ? 0 : 1);
      return typeOrder || naturalCompare(a.name, b.name);
    });

  if (!children.length) {
    renderEmpty(content, "This folder is empty", "No files or subfolders are currently inside this Google Drive folder.");
    return;
  }

  content.innerHTML = children.map((item) => {
    if (item.itemType === "folder") {
      return `
        <a class="action-card" href="/subject.html?folder=${encodeURIComponent(item.driveFileId)}" aria-label="Open folder ${escapeHtml(item.name)}">
          <span class="action-symbol action-symbol-wide">DIR</span>
          <span class="action-copy"><strong>${escapeHtml(item.name)}</strong><small>Folder</small></span>
          <span class="action-arrow">→</span>
        </a>`;
    }
    return `
      <article class="list-item exact-drive-file">
        <div class="list-item-main">
          <div><span class="badge">${itemLabel(item)}</span></div>
          <strong>${escapeHtml(item.name)}</strong>
          <small>${escapeHtml((item.path || []).join(" / "))}</small>
        </div>
        <div class="list-item-actions">
          <button class="button button-secondary button-small" type="button" data-preview-id="${escapeHtml(item.driveFileId)}">${isVideoFile(item) ? "Play video" : "Preview"}</button>
          ${isPdfFile(item) ? `<button class="button button-small" type="button" data-download-id="${escapeHtml(item.driveFileId)}">Download PDF</button>` : ""}
        </div>
      </article>`;
  }).join("");

  content.querySelectorAll("[data-preview-id]").forEach((button) => button.addEventListener("click", () => {
    const file = itemById.get(button.dataset.previewId);
    if (file) void showViewer(file);
  }));

  content.querySelectorAll("[data-download-id]").forEach((button) => button.addEventListener("click", async () => {
    const file = itemById.get(button.dataset.downloadId);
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

function saveCurrentProgress() {
  if (!currentViewingFile || !viewerVideo || !viewerVideo.duration || viewerVideo.duration <= 0) return;
  const now = Date.now();
  if (now - lastSaveProgressTime < 3500) return;
  lastSaveProgressTime = now;

  const currentTime = Math.floor(viewerVideo.currentTime);
  const duration = Math.floor(viewerVideo.duration);
  if (currentTime < 5) return;

  const data = {
    fileId: currentViewingFile.driveFileId,
    title: currentViewingFile.name,
    subject: currentFolder?.name || "Lecture",
    parentFolderId: currentViewingFile.parentFolderId,
    course: session.course,
    time: currentTime,
    duration,
    updatedAt: now
  };
  localStorage.setItem("pw_last_watched", JSON.stringify(data));
  localStorage.setItem(`pw_prog_${currentViewingFile.driveFileId}`, String(currentTime));
}

function checkAndResumeProgress() {
  clearWatchdog();
  if (!currentViewingFile || !viewerVideo) return;
  viewerStatus.textContent = "Streaming directly.";
  const resumeParam = Number(new URLSearchParams(window.location.search).get("resume"));
  const savedProg = Number(localStorage.getItem(`pw_prog_${currentViewingFile.driveFileId}`));
  const targetTime = resumeParam > 0 ? resumeParam : (savedProg > 10 ? savedProg : 0);

  if (targetTime > 10 && targetTime < (viewerVideo.duration || 99999) - 20) {
    viewerVideo.currentTime = targetTime;
    showToast(`Resumed at ${formatMediaTime(targetTime)}`, "info");
  }
}

// Mode Switcher
modeDirectBtn.addEventListener("click", () => {
  if (currentViewingFile && isVideoFile(currentViewingFile)) {
    void startDirectVideoStream(currentViewingFile, viewerRequestId);
  }
});

modeAdaptiveBtn.addEventListener("click", () => {
  if (currentViewingFile && isVideoFile(currentViewingFile)) {
    switchToAdaptivePlayer(currentViewingFile, viewerRequestId);
  }
});

// Playback & Gesture Controls
videoBack10.addEventListener("click", () => seekVideo(-10));
videoForward10.addEventListener("click", () => seekVideo(10));
videoSpeed.addEventListener("change", () => applyVideoSpeed(videoSpeed.value));
viewerVideo.addEventListener("timeupdate", () => {
  updateVideoTime();
  saveCurrentProgress();
});
viewerVideo.addEventListener("loadedmetadata", () => {
  updateVideoTime();
  checkAndResumeProgress();
});
viewerVideo.addEventListener("error", () => {
  const state = activeVideoState;
  if (!state || viewerModal.hidden || state.fallbackTriggered) return;
  state.fallbackTriggered = true;
  switchToAdaptivePlayer(state.file, state.requestId, "Direct stream blocked by Drive quota — switched to Adaptive Player.");
});

// Mobile Touch Gestures & Screen Lock
const videoContainer = document.getElementById("videoContainer");
const seekOverlayLeft = document.getElementById("seekOverlayLeft");
const seekOverlayRight = document.getElementById("seekOverlayRight");
const playerLockOverlay = document.getElementById("playerLockOverlay");
const videoLockBtn = document.getElementById("videoLockBtn");

let lastTapTime = 0;
let lastTapX = 0;

function triggerSeekFeedback(direction) {
  const overlay = direction === "left" ? seekOverlayLeft : seekOverlayRight;
  if (!overlay) return;
  overlay.hidden = false;
  setTimeout(() => { overlay.hidden = true; }, 500);
}

if (videoContainer) {
  videoContainer.addEventListener("touchend", (event) => {
    if (isPlayerLocked) return;
    const now = Date.now();
    const touch = event.changedTouches[0];
    if (!touch) return;
    const rect = videoContainer.getBoundingClientRect();
    const tapX = touch.clientX - rect.left;
    const width = rect.width;

    if (now - lastTapTime < 350 && Math.abs(tapX - lastTapX) < 80) {
      if (tapX < width * 0.45) {
        seekVideo(-10);
        triggerSeekFeedback("left");
      } else if (tapX > width * 0.55) {
        seekVideo(10);
        triggerSeekFeedback("right");
      }
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = tapX;
    }
  });
}

if (videoLockBtn) {
  videoLockBtn.addEventListener("click", () => {
    isPlayerLocked = !isPlayerLocked;
    playerLockOverlay.hidden = !isPlayerLocked;
    videoLockBtn.textContent = isPlayerLocked ? "🔒 Locked" : "🔓 Lock";
    showToast(isPlayerLocked ? "Player screen locked" : "Player unlocked", "info");
  });
}

if (playerLockOverlay) {
  playerLockOverlay.addEventListener("click", () => {
    isPlayerLocked = false;
    playerLockOverlay.hidden = true;
    if (videoLockBtn) videoLockBtn.textContent = "🔓 Lock";
    showToast("Player unlocked", "info");
  });
}

document.getElementById("closeViewerModal").addEventListener("click", closeViewer);
viewerModal.addEventListener("click", (event) => {
  if (event.target === viewerModal) closeViewer();
});
document.addEventListener("keydown", (event) => {
  if (viewerModal.hidden) return;
  if (event.key === "Escape") {
    closeViewer();
    return;
  }
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
  if (!videoPlayerShell.hidden && !viewerVideo.hidden && event.key === "ArrowLeft") {
    event.preventDefault();
    seekVideo(-10);
  }
  if (!videoPlayerShell.hidden && !viewerVideo.hidden && event.key === "ArrowRight") {
    event.preventDefault();
    seekVideo(10);
  }
});

// Load Folder Contents
try {
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", session.course)));
  allItems = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
  itemById = new Map(allItems.map((item) => [item.driveFileId, item]));
  const root = allItems.find((item) => item.itemType === "course-root");
  if (!root) {
    renderEmpty(content, "Synchronisation required", "The administrator must synchronise this course again.");
  } else {
    const selected = requestedFolderId ? itemById.get(requestedFolderId) : root;
    const folder = selected && ["folder", "course-root"].includes(selected.itemType) ? selected : root;
    renderFolder(folder);
    const requestedFile = requestedOpenId ? itemById.get(requestedOpenId) : null;
    if (requestedFile?.itemType === "file" && requestedFile.parentFolderId === folder.driveFileId) {
      void showViewer(requestedFile);
    }
  }
} catch (error) {
  console.error(error);
  renderEmpty(content, "Folder unavailable", "Refresh the page or ask the administrator to synchronise Google Drive.");
  showToast("Course content is temporarily unavailable.", "error");
}
