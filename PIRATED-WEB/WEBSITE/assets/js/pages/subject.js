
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
    duration: duration,
    updatedAt: now
  };
  localStorage.setItem("pw_last_watched", JSON.stringify(data));
  localStorage.setItem(`pw_prog_${currentViewingFile.driveFileId}`, String(currentTime));
}

function checkAndResumeProgress() {
  if (!currentViewingFile || !viewerVideo) return;
  const resumeParam = Number(new URLSearchParams(window.location.search).get("resume"));
  const savedProg = Number(localStorage.getItem(`pw_prog_${currentViewingFile.driveFileId}`));
  const targetTime = resumeParam > 0 ? resumeParam : (savedProg > 10 ? savedProg : 0);

  if (targetTime > 10 && targetTime < (viewerVideo.duration || 99999) - 20) {
    viewerVideo.currentTime = targetTime;
    showToast(`Resumed at ${formatMediaTime(targetTime)}`, "info");
  }
}


function renderCompanionMaterials(file) {
  const container = document.getElementById("companionMaterials");
  const list = document.getElementById("companionList");
  if (!container || !list) return;

  // Find all PDFs in the same parent folder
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

import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { createDriveTicket, createDriveTicketInfo, isPdfFile, isVideoFile } from "../shared/drive.js";
import {
  VideoCacheBridge,
  VIDEO_WIFI_WARNING_BYTES,
  createVideoCachePlan,
  formatBytes,
  hasStorageFor,
  playbackCacheActions,
  rangeLength
} from "../shared/video-cache.js";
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
const viewerFrame = document.getElementById("viewerFrame");
const viewerVideo = document.getElementById("viewerVideo");
const videoPlayerShell = document.getElementById("videoPlayerShell");
const videoBack10 = document.getElementById("videoBack10");
const videoForward10 = document.getElementById("videoForward10");
const videoSpeed = document.getElementById("videoSpeed");
const videoTime = document.getElementById("videoTime");
const videoQuickControls = document.getElementById("videoQuickControls");
const videoCacheStatus = document.getElementById("videoCacheStatus");
const videoCacheLabel = document.getElementById("videoCacheLabel");
const videoCacheDetail = document.getElementById("videoCacheDetail");
const videoCachePercent = document.getElementById("videoCachePercent");
const videoCacheProgress = document.getElementById("videoCacheProgress");
const videoWifiPrompt = document.getElementById("videoWifiPrompt");
const videoWifiMessage = document.getElementById("videoWifiMessage");
const videoWifiContinue = document.getElementById("videoWifiContinue");
const videoWifiCancel = document.getElementById("videoWifiCancel");
const viewerStatus = document.getElementById("viewerStatus");
const viewerOpenLink = document.getElementById("viewerOpenLink");

let viewerRequestId = 0;
let allItems = [];
let currentFolder = null;
let itemById = new Map();
let videoCacheBridgePromise = null;
let activeVideoState = null;
let pendingWifiDecision = null;
let currentViewingFile = null;
let isPlayerLocked = false;
let lastSaveProgressTime = 0;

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
}

function resetVideoCacheUi() {
  videoCacheStatus.hidden = true;
  videoCacheStatus.classList.remove("is-error");
  videoCacheLabel.textContent = "Preparing smart cache…";
  videoCacheDetail.textContent = "Checking browser storage.";
  videoCachePercent.textContent = "0%";
  videoCacheProgress.value = 0;
  videoWifiPrompt.hidden = true;
}

function setVideoCacheUi({ label, detail, progress = 0, percent = "", error = false }) {
  videoCacheStatus.hidden = false;
  videoCacheStatus.classList.toggle("is-error", Boolean(error));
  videoCacheLabel.textContent = label;
  videoCacheDetail.textContent = detail;
  videoCacheProgress.value = Math.max(0, Math.min(100, Number(progress) || 0));
  videoCachePercent.textContent = percent || `${Math.round(videoCacheProgress.value)}%`;
}

function resolveWifiDecision(approved) {
  if (!pendingWifiDecision) return;
  const resolve = pendingWifiDecision;
  pendingWifiDecision = null;
  videoWifiPrompt.hidden = true;
  resolve(Boolean(approved));
}

function requestWifiApproval(file) {
  const size = Math.max(0, Number(file?.size) || 0);
  if (size <= VIDEO_WIFI_WARNING_BYTES) return Promise.resolve(true);
  videoWifiMessage.textContent = `This video is ${formatBytes(size)}. Wi-Fi is recommended because staged caching downloads large sections ahead of playback.`;
  videoWifiPrompt.hidden = false;
  viewerStatus.textContent = "Large video detected. Connect to Wi-Fi if possible before continuing.";
  return new Promise((resolve) => {
    resolveWifiDecision(false);
    pendingWifiDecision = resolve;
  });
}

async function getVideoCacheBridge() {
  if (!VideoCacheBridge.supported()) throw new Error("Smart staged caching is not supported by this browser/WebView.");
  if (!videoCacheBridgePromise) {
    const bridge = new VideoCacheBridge({
      uid: session.user.uid,
      ticketProvider: (file) => createDriveTicketInfo(file, session.course, "inline")
    });
    videoCacheBridgePromise = bridge.initialize().catch((error) => {
      bridge.destroy();
      videoCacheBridgePromise = null;
      throw error;
    });
  }
  return videoCacheBridgePromise;
}

function sortedVideosBeside(file) {
  return allItems
    .filter((item) => item.itemType === "file" && item.parentFolderId === file.parentFolderId && isVideoFile(item))
    .sort((a, b) => naturalCompare(a.name, b.name));
}

function nextVideoFor(file) {
  const videos = sortedVideosBeside(file);
  const index = videos.findIndex((item) => item.driveFileId === file.driveFileId);
  return index >= 0 ? videos[index + 1] || null : null;
}

function cancelCacheTask(task) {
  try {
    task?.cancel?.();
  } catch {
    // Cancellation is best-effort; cleanup still continues.
  }
}

async function releaseCurrentVideoState() {
  const state = activeVideoState;
  activeVideoState = null;
  if (!state) return;
  for (const task of Object.values(state.tasks || {})) cancelCacheTask(task);
  cancelCacheTask(state.nextTask);
  if (state.bridge && state.session) await state.bridge.clearSession(state.session).catch(() => null);
}

async function closeViewerMedia() {
  resolveWifiDecision(false);
  viewerFrame.src = "about:blank";
  viewerFrame.hidden = true;
  viewerVideo.pause();
  viewerVideo.removeAttribute("src");
  viewerVideo.load();
  videoPlayerShell.hidden = true;
  resetVideoControls();
  resetVideoCacheUi();
  viewerOpenLink.hidden = true;
  viewerOpenLink.removeAttribute("href");
  await releaseCurrentVideoState();
}

async function closeViewer() {
  viewerRequestId += 1;
  viewerModal.hidden = true;
  document.body.classList.remove("modal-open");
  viewerStatus.textContent = "";
  await closeViewerMedia();
}

async function beginDirectVideo(file, requestId, message = "Smart cache unavailable. Using the secure live stream instead.") {
  const url = await createDriveTicket(file, session.course, "inline");
  if (requestId !== viewerRequestId) return;
  viewerVideo.src = url;
  viewerVideo.hidden = false;
  videoQuickControls.hidden = false;
  resetVideoControls();
  viewerVideo.hidden = false;
  videoQuickControls.hidden = false;
  viewerStatus.textContent = message;
  await viewerVideo.play().catch(() => {});
}

async function beginSmartPlayback(state) {
  if (state.playbackStarted || state.requestId !== viewerRequestId) return;
  state.playbackStarted = true;
  viewerVideo.src = state.session.virtualUrl;
  viewerVideo.hidden = false;
  videoQuickControls.hidden = false;
  resetVideoControls();
  viewerVideo.hidden = false;
  videoQuickControls.hidden = false;
  viewerStatus.textContent = "Playback started after the first 20% was cached. The next cache stages continue automatically.";
  await viewerVideo.play().catch(() => {});
}

function stagePercent(base, width, completed, total) {
  const fraction = total > 0 ? completed / total : 1;
  return Math.min(base + width, base + width * fraction);
}

async function startStagePrefetch(state, name, range, ui) {
  if (state.cacheDisabled || state.requestId !== viewerRequestId) return null;
  const required = rangeLength(range);
  const enough = await hasStorageFor(required).catch(() => true);
  if (state.requestId !== viewerRequestId) return null;
  if (!enough) {
    setVideoCacheUi({
      label: "Browser storage limit reached",
      detail: `${ui.label} could not be stored safely. Playback can still fetch that section live.`,
      progress: 100,
      percent: "Live",
      error: true
    });
    return null;
  }

  const task = state.bridge.prefetch(state.session, range, {
    onProgress: (progress) => {
      if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
      const stageProgress = progress.totalBytes ? progress.completedBytes / progress.totalBytes : 1;
      const overall = stagePercent(ui.base, ui.width, progress.completedBytes, progress.totalBytes);
      setVideoCacheUi({
        label: ui.label,
        detail: ui.detail,
        progress: stageProgress * 100,
        percent: `${Math.floor(overall)}% ready`
      });
      if (name === "first40" && progress.completedBytes >= state.session.plan.startPlaybackAtBytes) {
        void beginSmartPlayback(state);
      }
    }
  });
  state.tasks[name] = task;
  task.promise.then(() => {
    if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
    setVideoCacheUi({
      label: ui.doneLabel,
      detail: ui.doneDetail,
      progress: 100,
      percent: `${Math.round(ui.base + ui.width)}% ready`
    });
  }).catch((error) => {
    if (error?.name === "AbortError" || state.requestId !== viewerRequestId || activeVideoState !== state) return;
    console.error(error);
    setVideoCacheUi({
      label: "Background caching paused",
      detail: "The player will request any missing section live. Cached sections already on the device are still usable.",
      progress: 100,
      percent: "Live",
      error: true
    });
    if (name === "first40" && !state.playbackStarted) void beginSmartPlayback(state);
  });
  return task;
}

async function preloadNextVideo(state) {
  if (state.nextPreloadStarted || state.cacheDisabled || state.requestId !== viewerRequestId) return;
  state.nextPreloadStarted = true;
  const nextFile = state.nextFile;
  if (!nextFile || !Number(nextFile.size)) {
    setVideoCacheUi({
      label: "Final section ready",
      detail: nextFile ? "The next video has no indexed size, so its 20% preload was skipped." : "There is no next video in this folder to preload.",
      progress: 100,
      percent: "90%+"
    });
    return;
  }

  try {
    const nextPlan = createVideoCachePlan(nextFile.size);
    const enough = await hasStorageFor(rangeLength(nextPlan.nextVideo20)).catch(() => true);
    if (!enough) {
      setVideoCacheUi({
        label: "Next-video preload skipped",
        detail: "There is not enough browser storage for the next video's first 20%.",
        progress: 100,
        percent: "90%+",
        error: true
      });
      return;
    }
    const nextSession = await state.bridge.initializeSession(nextFile);
    if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
    state.nextSession = nextSession;
    const task = state.bridge.prefetch(nextSession, nextPlan.nextVideo20, {
      onProgress: (progress) => {
        if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
        const fraction = progress.totalBytes ? progress.completedBytes / progress.totalBytes : 1;
        setVideoCacheUi({
          label: "Preloading next video",
          detail: `${nextFile.name}: only its first 20% is being prepared.`,
          progress: fraction * 100,
          percent: `${Math.floor(fraction * 20)}% next`
        });
      }
    });
    state.nextTask = task;
    task.promise.then(() => {
      if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
      setVideoCacheUi({
        label: "Next video ready to start faster",
        detail: `${nextFile.name}: first 20% cached.`,
        progress: 100,
        percent: "20% next"
      });
    }).catch((error) => {
      if (error?.name === "AbortError" || state.requestId !== viewerRequestId || activeVideoState !== state) return;
      console.error(error);
      setVideoCacheUi({
        label: "Next-video preload paused",
        detail: "The current video is unaffected. The next video can still load normally when opened.",
        progress: 100,
        percent: "Skipped",
        error: true
      });
    });
  } catch (error) {
    console.error(error);
    if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
    setVideoCacheUi({
      label: "Next-video preload unavailable",
      detail: error.message || "The next video could not be prepared.",
      progress: 100,
      percent: "Skipped",
      error: true
    });
  }
}

async function updateSmartCachePlayback() {
  const state = activeVideoState;
  if (!state || state.cacheDisabled || state.requestId !== viewerRequestId) return;
  const duration = Number(viewerVideo.duration || 0);
  if (!Number.isFinite(duration) || duration <= 0) return;
  const fraction = Math.max(0, Math.min(1, Number(viewerVideo.currentTime || 0) / duration));
  const actions = playbackCacheActions(fraction);

  if (actions.cacheNext40 && !state.stage2Started) {
    state.stage2Started = true;
    void startStagePrefetch(state, "next40", state.session.plan.next40, {
      base: 40,
      width: 40,
      label: "Caching the next 40%",
      detail: "Playback passed 20%, so the 40–80% section is being cached.",
      doneLabel: "40–80% section cached",
      doneDetail: "The middle 40% is ready."
    });
  }

  if (actions.deleteFirst40 && !state.first40Deleted) {
    state.first40Deleted = true;
    cancelCacheTask(state.tasks.first40);
    await state.bridge.deleteRange(state.session, state.session.plan.first40).catch((error) => console.error(error));
    if (activeVideoState === state) {
      videoCacheDetail.textContent = "Playback passed 40%, so the first 40% cache was released from device storage.";
    }
  }

  if (actions.cacheLast20 && !state.stage3Started) {
    state.stage3Started = true;
    void startStagePrefetch(state, "last20", state.session.plan.last20, {
      base: 80,
      width: 20,
      label: "Caching the final 20%",
      detail: "Playback passed 60%, so the 80–100% section is being cached.",
      doneLabel: "Final 20% cached",
      doneDetail: "The last section is ready."
    });
  }

  if (actions.deleteMiddle40 && !state.middle40Deleted) {
    state.middle40Deleted = true;
    cancelCacheTask(state.tasks.next40);
    await state.bridge.deleteRange(state.session, state.session.plan.next40).catch((error) => console.error(error));
    if (activeVideoState === state) {
      videoCacheDetail.textContent = "Playback passed 90%, so older middle cache was released and the next-video preload can begin.";
      void preloadNextVideo(state);
    }
  }
}

async function handleVideoEnded() {
  const state = activeVideoState;
  if (!state || state.cacheDisabled || state.finalCacheReleased) return;
  state.finalCacheReleased = true;
  cancelCacheTask(state.tasks.last20);
  await state.bridge.deleteRange(state.session, state.session.plan.last20).catch((error) => console.error(error));
  if (activeVideoState === state) {
    setVideoCacheUi({
      label: "Video completed",
      detail: state.nextFile ? "Current-video cache was released. Any completed next-video 20% preload is kept ready." : "Current-video cache was released from device storage.",
      progress: 100,
      percent: "Done"
    });
  }
}

async function prepareSmartVideo(file, requestId) {
  videoPlayerShell.hidden = false;
  resetVideoControls();
  resetVideoCacheUi();
  videoCacheStatus.hidden = false;

  const approved = await requestWifiApproval(file);
  if (!approved || requestId !== viewerRequestId) {
    if (requestId === viewerRequestId) await closeViewer();
    return;
  }

  try {
    setVideoCacheUi({
      label: "Preparing smart cache",
      detail: "Starting the first 0–40% cache. Playback will begin when 20% is ready.",
      progress: 0,
      percent: "0% ready"
    });
    const bridge = await getVideoCacheBridge();
    if (requestId !== viewerRequestId) return;
    const cacheSession = await bridge.initializeSession(file);
    if (requestId !== viewerRequestId) {
      await bridge.clearSession(cacheSession).catch(() => null);
      return;
    }
    const state = {
      requestId,
      file,
      nextFile: nextVideoFor(file),
      bridge,
      session: cacheSession,
      playbackStarted: false,
      cacheDisabled: false,
      fallbackAttempted: false,
      stage2Started: false,
      first40Deleted: false,
      stage3Started: false,
      middle40Deleted: false,
      nextPreloadStarted: false,
      finalCacheReleased: false,
      tasks: {},
      nextTask: null,
      nextSession: null
    };
    activeVideoState = state;

    const enough = await hasStorageFor(rangeLength(cacheSession.plan.first40)).catch(() => true);
    if (requestId !== viewerRequestId || activeVideoState !== state) return;
    if (!enough) {
      state.cacheDisabled = true;
      setVideoCacheUi({
        label: "Not enough browser storage for the first 40%",
        detail: "The video will use the secure live stream instead of filling device storage.",
        progress: 100,
        percent: "Live",
        error: true
      });
      await beginSmartPlayback(state);
      return;
    }

    await startStagePrefetch(state, "first40", cacheSession.plan.first40, {
      base: 0,
      width: 40,
      label: "Caching the first 40%",
      detail: "Playback starts automatically when the cached amount reaches 20%.",
      doneLabel: "First 40% cached",
      doneDetail: "The first cache stage is complete."
    });
  } catch (error) {
    console.error(error);
    if (requestId !== viewerRequestId) return;
    setVideoCacheUi({
      label: "Smart cache unavailable",
      detail: error.message || "This browser could not start staged caching.",
      progress: 100,
      percent: "Live",
      error: true
    });
    await beginDirectVideo(file, requestId);
  }
}

async function showViewer(file) {
  const requestId = ++viewerRequestId;
  currentViewingFile = file;
  await closeViewerMedia();
  if (requestId !== viewerRequestId) return;
  document.getElementById("viewerTitle").textContent = file.name;
  renderCompanionMaterials(file);
  viewerStatus.textContent = "Preparing secure access…";
  viewerModal.hidden = false;
  document.body.classList.add("modal-open");

  try {
    if (isVideoFile(file)) {
      await prepareSmartVideo(file, requestId);
      return;
    }

    const inlineUrl = await createDriveTicket(file, session.course, "inline");
    if (requestId !== viewerRequestId) return;
    viewerFrame.src = inlineUrl;
    viewerFrame.hidden = false;
    viewerStatus.textContent = "Secure preview ready.";

    if (isPdfFile(file)) {
      const downloadUrl = await createDriveTicket(file, session.course, "download");
      if (requestId !== viewerRequestId) return;
      viewerOpenLink.href = downloadUrl;
      viewerOpenLink.hidden = false;
    }
  } catch (error) {
    console.error(error);
    viewerStatus.textContent = error.message || "The file could not be opened.";
    showToast(viewerStatus.textContent, "error");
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

videoWifiContinue.addEventListener("click", () => resolveWifiDecision(true));
videoWifiCancel.addEventListener("click", () => resolveWifiDecision(false));
videoBack10.addEventListener("click", () => seekVideo(-10));
videoForward10.addEventListener("click", () => seekVideo(10));
videoSpeed.addEventListener("change", () => applyVideoSpeed(videoSpeed.value));
viewerVideo.addEventListener("timeupdate", () => {
  updateVideoTime();
  void updateSmartCachePlayback();
});
viewerVideo.addEventListener("loadedmetadata", updateVideoTime);
viewerVideo.addEventListener("durationchange", updateVideoTime);
viewerVideo.addEventListener("ended", () => void handleVideoEnded());
viewerVideo.addEventListener("ratechange", () => {
  const clamped = clampVideoPlaybackRate(viewerVideo.playbackRate);
  if (viewerVideo.playbackRate !== clamped) viewerVideo.playbackRate = clamped;
  videoSpeed.value = String(clamped);
});
viewerVideo.addEventListener("error", async () => {
  const state = activeVideoState;
  if (!state || viewerModal.hidden) return;
  if (state.previewFallbackAttempted) return;

  if (!state.fallbackAttempted) {
    state.fallbackAttempted = true;
    state.cacheDisabled = true;
    for (const task of Object.values(state.tasks || {})) cancelCacheTask(task);
    cancelCacheTask(state.nextTask);
    const resumeAt = Number(viewerVideo.currentTime || 0);
    try {
      const ticket = await createDriveTicketInfo(state.file, session.course, "inline");
      if (activeVideoState !== state || state.requestId !== viewerRequestId) return;
      state.previewUrl = ticket.previewUrl || `https://drive.google.com/file/d/${encodeURIComponent(state.file.driveFileId)}/preview`;
      viewerVideo.src = ticket.url;
      viewerVideo.hidden = false;
      videoQuickControls.hidden = false;
      viewerStatus.textContent = "Smart-cache playback encountered an error, so the player switched to the secure live stream.";
      viewerVideo.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(resumeAt) && resumeAt > 0 && resumeAt < viewerVideo.duration) viewerVideo.currentTime = resumeAt;
        void viewerVideo.play().catch(() => {});
      }, { once: true });
    } catch (error) {
      console.error(error);
      state.previewFallbackAttempted = true;
      videoPlayerShell.hidden = true;
      viewerFrame.src = `https://drive.google.com/file/d/${encodeURIComponent(state.file.driveFileId)}/preview`;
      viewerFrame.hidden = false;
      viewerStatus.textContent = "Switched to Google Drive adaptive player.";
    }
    return;
  }

  state.previewFallbackAttempted = true;
  viewerVideo.pause();
  viewerVideo.removeAttribute("src");
  videoPlayerShell.hidden = true;
  viewerFrame.src = state.previewUrl || `https://drive.google.com/file/d/${encodeURIComponent(state.file.driveFileId)}/preview`;
  viewerFrame.hidden = false;
  viewerStatus.textContent = "Switched to Google Drive adaptive player.";
});

document.getElementById("closeViewerModal").addEventListener("click", () => void closeViewer());
viewerModal.addEventListener("click", (event) => {
  if (event.target === viewerModal) void closeViewer();
});
document.addEventListener("keydown", (event) => {
  if (viewerModal.hidden) return;
  if (event.key === "Escape") {
    void closeViewer();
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
window.addEventListener("pagehide", () => {
  const state = activeVideoState;
  if (!state) return;
  for (const task of Object.values(state.tasks || {})) cancelCacheTask(task);
  cancelCacheTask(state.nextTask);
});

try {
  const snapshot = await getDocs(query(collection(db, "courseContent"), where("course", "==", session.course)));
  allItems = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
  itemById = new Map(allItems.map((item) => [item.driveFileId, item]));
  const root = allItems.find((item) => item.itemType === "course-root");
  if (!root) {
    renderEmpty(content, "Synchronisation required", "The administrator must synchronise this course again using the exact Drive mirror release.");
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


// Mobile Video Gestures & Double-Tap Seek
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
      // Double tap detected!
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

viewerVideo.addEventListener("timeupdate", saveCurrentProgress);
viewerVideo.addEventListener("loadedmetadata", checkAndResumeProgress);
