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
import {
  ENCODED_SPEED_MULTIPLIER,
  computeVideoStats,
  formatBacklogHours,
  getBacklogAlarmTier,
  getInitialProgressMap,
  persistLastWatched,
  persistVideoProgress,
  resolveVideoDuration
} from "../shared/progress.js?v=8.17.4";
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
const customPlayerBar = document.getElementById("customPlayerBar");
const customSeekBar = document.getElementById("customSeekBar");
const customBufferedBar = document.getElementById("customBufferedBar");
const customPlayPauseBtn = document.getElementById("customPlayPauseBtn");
const customBack10Btn = document.getElementById("customBack10Btn");
const customFwd10Btn = document.getElementById("customFwd10Btn");
const customPlayerTime = document.getElementById("customPlayerTime");
const customMuteBtn = document.getElementById("customMuteBtn");
const customVolumeBar = document.getElementById("customVolumeBar");
const customSpeedSelect = document.getElementById("customSpeedSelect");
const customFullscreenBtn = document.getElementById("customFullscreenBtn");
let isScrubbingSeekBar = false;
let playerControlsHideTimer = null;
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
const folderProgressSection = document.getElementById("folderProgressSection");
const folderCompletedBadge = document.getElementById("folderCompletedBadge");
const folderCompletedText = document.getElementById("folderCompletedText");
const folderBacklogText = document.getElementById("folderBacklogText");
const folderProgressBar = document.getElementById("folderProgressBar");
const folderProgressNote = document.getElementById("folderProgressNote");
const videoCompletePrompt = document.getElementById("videoCompletePrompt");
const videoMarkCompleteBtn = document.getElementById("videoMarkCompleteBtn");
const videoDismissCompleteBtn = document.getElementById("videoDismissCompleteBtn");

const DEFAULT_UI_SPEED = 1;
const ACTUAL_SPEED_FACTOR = 0.5; // UI 1x plays at actual 0.5x (2x-encoded lectures)
const progressMap = getInitialProgressMap(session);
let lastCloudSyncTime = 0;
let completionPromptDismissedForId = "";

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
  const rawCur = viewerVideo.currentTime || 0;
  const rawDur = viewerVideo.duration || 0;
  const realCurrent = rawCur * ENCODED_SPEED_MULTIPLIER;
  const realDuration = rawDur * ENCODED_SPEED_MULTIPLIER;
  const label = `${formatMediaTime(realCurrent)} / ${formatMediaTime(realDuration)}`;
  videoTime.textContent = label;
  if (customPlayerTime) customPlayerTime.textContent = label;
  if (customSeekBar && !isScrubbingSeekBar && rawDur > 0 && Number.isFinite(rawDur)) {
    customSeekBar.value = String(Math.round((rawCur / rawDur) * 1000));
  }
  if (customBufferedBar && rawDur > 0 && viewerVideo.buffered?.length) {
    try {
      const end = viewerVideo.buffered.end(viewerVideo.buffered.length - 1);
      customBufferedBar.style.width = `${Math.min(100, Math.round((end / rawDur) * 100))}%`;
    } catch {}
  }
}

function updatePlayPauseIcon() {
  if (!customPlayPauseBtn) return;
  customPlayPauseBtn.textContent = viewerVideo.paused ? "▶" : "⏸";
}

function showCustomControlsTemporarily() {
  if (!customPlayerBar || customPlayerBar.hidden) return;
  customPlayerBar.classList.remove("controls-hidden");
  clearTimeout(playerControlsHideTimer);
  if (!viewerVideo.paused) {
    playerControlsHideTimer = setTimeout(() => {
      if (!viewerVideo.paused && !isScrubbingSeekBar) {
        customPlayerBar.classList.add("controls-hidden");
      }
    }, 3000);
  }
}

function seekVideo(deltaSeconds) {
  // Seeking +/-10 real lecture seconds = +/-5 raw video seconds at 0.5x playback
  const rawDelta = deltaSeconds * ACTUAL_SPEED_FACTOR;
  viewerVideo.currentTime = nextVideoTime(viewerVideo.currentTime, viewerVideo.duration, rawDelta);
  updateVideoTime();
}

function applyVideoSpeed(uiValue) {
  const uiRate = clampVideoPlaybackRate(uiValue);
  const actualRate = Number((uiRate * ACTUAL_SPEED_FACTOR).toFixed(3));
  viewerVideo.defaultPlaybackRate = actualRate;
  viewerVideo.playbackRate = actualRate;
  videoSpeed.value = String(uiRate);
  if (customSpeedSelect) customSpeedSelect.value = String(uiRate);
}

function resetVideoControls() {
  applyVideoSpeed(DEFAULT_UI_SPEED);
  videoTime.textContent = "0:00 / 0:00";
  if (customPlayerTime) customPlayerTime.textContent = "0:00 / 0:00";
  if (customSeekBar) customSeekBar.value = "0";
  if (customBufferedBar) customBufferedBar.style.width = "0%";
  if (customPlayerBar) {
    customPlayerBar.hidden = true;
    customPlayerBar.classList.remove("controls-hidden");
  }
  updatePlayPauseIcon();
  viewerVideo.hidden = true;
  videoQuickControls.hidden = true;
  if (videoCompletePrompt) videoCompletePrompt.hidden = true;
  completionPromptDismissedForId = "";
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
  if (!VideoCacheBridge.supported()) throw new Error("Smart staged caching is not supported by this browser.");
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
    // Best-effort cancellation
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

let streamStartupTimer = null;
const STREAM_STARTUP_TIMEOUT_MS = 35_000;
const MAX_STARTUP_RETRIES = 2;

function clearStreamStartupTimer() {
  if (streamStartupTimer) {
    clearTimeout(streamStartupTimer);
    streamStartupTimer = null;
  }
}

async function closeViewerMedia() {
  clearStreamStartupTimer();
  resolveWifiDecision(false);
  iframeStage.hidden = true;
  viewerFrame.src = "about:blank";
  viewerVideo.pause();
  viewerVideo.removeAttribute("src");
  viewerVideo.load();
  videoPlayerShell.hidden = true;
  resetVideoControls();
  resetVideoCacheUi();
  viewerOpenLink.hidden = true;
  viewerOpenLink.removeAttribute("href");
  const comp = document.getElementById("companionMaterials");
  if (comp) comp.hidden = true;
  await releaseCurrentVideoState();
}

async function closeViewer() {
  viewerRequestId += 1;
  viewerModal.hidden = true;
  document.body.classList.remove("modal-open");
  viewerStatus.textContent = "";
  await closeViewerMedia();
}

async function fallbackToProxyStream(file, requestId, message = "Streaming continuously via Cloudflare Edge.", attempt = 0) {
  if (requestId !== viewerRequestId || !file) return;
  clearStreamStartupTimer();
  await releaseCurrentVideoState();
  try {
    const ticket = await createDriveTicketInfo(file, session.course, "inline");
    if (requestId !== viewerRequestId) return;
    const streamUrl = attempt > 0
      ? `${ticket.url}&retry=${attempt}&t=${Date.now()}`
      : ticket.url;
    videoPlayerShell.hidden = false;
    viewerVideo.src = streamUrl;
    applyVideoSpeed(videoSpeed.value || DEFAULT_UI_SPEED);
    viewerVideo.hidden = false;
    videoQuickControls.hidden = false;
    if (customPlayerBar) {
      customPlayerBar.hidden = false;
      showCustomControlsTemporarily();
    }
    viewerStatus.textContent = attempt > 0
      ? `${message} (Reconnected #${attempt})`
      : message;
    void viewerVideo.play().catch((playErr) => {
      if (requestId !== viewerRequestId || viewerModal.hidden) return;
      updatePlayPauseIcon();
      if (customPlayerBar) customPlayerBar.classList.remove("controls-hidden");
      if (playErr?.name === "NotAllowedError") {
        viewerStatus.textContent = "Ready — tap ▶ Play to start (browser blocked autoplay).";
      }
    });

    if (attempt < MAX_STARTUP_RETRIES) {
      streamStartupTimer = setTimeout(() => {
        if (requestId !== viewerRequestId || viewerModal.hidden) return;
        if (viewerVideo.readyState >= 2 || (viewerVideo.buffered && viewerVideo.buffered.length > 0)) {
          clearStreamStartupTimer();
          return;
        }
        viewerStatus.textContent = `Reconnecting to faster Google Drive route (${attempt + 1}/${MAX_STARTUP_RETRIES})…`;
        void fallbackToProxyStream(file, requestId, message, attempt + 1);
      }, STREAM_STARTUP_TIMEOUT_MS);
    }
  } catch (err) {
    console.error(err);
    viewerStatus.textContent = err.message || "Video stream unavailable.";
    showToast(err.message || "Video stream unavailable.", "error");
  }
}

viewerVideo?.addEventListener("loadeddata", clearStreamStartupTimer);
viewerVideo?.addEventListener("canplay", clearStreamStartupTimer);
viewerVideo?.addEventListener("playing", clearStreamStartupTimer);

async function beginSmartPlayback(state) {
  if (state.playbackStarted || state.requestId !== viewerRequestId) return;
  state.playbackStarted = true;
  viewerVideo.src = state.session.virtualUrl;
  applyVideoSpeed(videoSpeed.value || DEFAULT_UI_SPEED);
  viewerVideo.hidden = false;
  videoQuickControls.hidden = false;
  if (customPlayerBar) {
    customPlayerBar.hidden = false;
    showCustomControlsTemporarily();
  }
  if (state.resumeRawTime > 2) {
    const seekTarget = state.resumeRawTime;
    viewerVideo.addEventListener("loadedmetadata", () => {
      if (requestIdMatches(state.requestId) && Number.isFinite(viewerVideo.duration) && seekTarget < viewerVideo.duration - 2) {
        viewerVideo.currentTime = seekTarget;
      }
    }, { once: true });
  }
  viewerStatus.textContent = "⚡ Smooth Buffer active (3× parallel chunks cached locally).";
  await viewerVideo.play().catch((playErr) => {
    updatePlayPauseIcon();
    if (customPlayerBar) customPlayerBar.classList.remove("controls-hidden");
    if (playErr?.name === "NotAllowedError") {
      viewerStatus.textContent = "⚡ Smooth Buffer ready — tap ▶ Play to start.";
    }
  });
}

function requestIdMatches(rid) {
  return rid === viewerRequestId && !viewerModal.hidden;
}

async function startSmoothBufferMode(file) {
  if (!file) return;
  const resumeRawTime = Number(viewerVideo.currentTime || 0);
  const requestId = ++viewerRequestId;
  clearStreamStartupTimer();
  await releaseCurrentVideoState();
  if (requestId !== viewerRequestId) return;

  videoPlayerShell.hidden = false;
  videoCacheStatus.hidden = false;
  setVideoCacheUi({
    label: "⚡ Smooth Buffer (3× parallel chunks)",
    detail: "Initializing local chunk cache…",
    progress: 2
  });
  viewerStatus.textContent = "Starting 3× parallel Smooth Buffer…";

  try {
    const bridge = await getVideoCacheBridge();
    if (requestId !== viewerRequestId) return;
    const cacheSession = await bridge.initializeSession(file);
    if (requestId !== viewerRequestId) return;

    const siblings = sortedVideosBeside(file);
    const idx = siblings.findIndex((item) => item.driveFileId === file.driveFileId);
    const nextFile = idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;

    const state = {
      requestId,
      file,
      nextFile,
      bridge,
      session: cacheSession,
      resumeRawTime,
      playbackStarted: false,
      cacheDisabled: false,
      stage2Started: false,
      stage3Started: false,
      first40Deleted: false,
      middle40Deleted: false,
      finalCacheReleased: false,
      tasks: {}
    };
    activeVideoState = state;

    await startStagePrefetch(state, "first40", cacheSession.plan.initial20, {
      base: 0,
      width: 40,
      label: "⚡ Caching initial chunks (3× parallel)",
      detail: "Pulling first chunks at 3× speed for stutter-free playback…",
      doneLabel: "⚡ Smooth Buffer ready",
      doneDetail: "Playing locally from IndexedDB cache."
    });
    if (requestId !== viewerRequestId || state.cacheDisabled) return;
    await beginSmartPlayback(state);
  } catch (err) {
    console.warn("Smooth Buffer fallback to direct stream:", err);
    videoCacheStatus.hidden = true;
    showToast("Smooth Buffer unavailable in this browser — using Direct Stream.", "info");
    await fallbackToProxyStream(file, requestId, "Streaming continuously via Cloudflare Edge.");
  }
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
      detail: `${ui.label} could not be stored safely. Playback can still fetch chunks live.`,
      progress: 100,
      percent: "Live",
      error: true
    });
    return null;
  }

  const task = state.bridge.prefetch(state.session, range, {
    onProgress: ({ completedBytes, totalBytes }) => {
      if (state.requestId !== viewerRequestId || activeVideoState !== state || state.cacheDisabled) return;
      const pct = stagePercent(ui.base, ui.width, completedBytes, totalBytes);
      setVideoCacheUi({
        label: ui.label,
        detail: `${ui.detail} (${formatBytes(completedBytes)} / ${formatBytes(totalBytes)})`,
        progress: pct
      });
      if (name === "first40" && !state.playbackStarted && completedBytes >= state.session.plan.startPlaybackAtBytes) {
        void beginSmartPlayback(state);
      }
    }
  });
  state.tasks[name] = task;

  try {
    await task.promise;
    if (state.requestId !== viewerRequestId || activeVideoState !== state) return task;
    setVideoCacheUi({
      label: ui.doneLabel,
      detail: ui.doneDetail,
      progress: ui.base + ui.width
    });
    if (name === "first40" && !state.playbackStarted) {
      await beginSmartPlayback(state);
    }
    return task;
  } catch (error) {
    if (state.requestId !== viewerRequestId || activeVideoState !== state) return task;
    if (String(error?.message || "").toLowerCase().includes("cancel")) return task;
    throw error;
  }
}

async function preloadNextVideo(state) {
  if (!state.nextFile || state.nextPreloadStarted || state.cacheDisabled) return;
  state.nextPreloadStarted = true;
  try {
    const nextSize = Number(state.nextFile.size || 0);
    if (!nextSize) return;
    const nextPlan = createVideoCachePlan(nextSize);
    const needed = rangeLength(nextPlan.nextVideo20);
    const enough = await hasStorageFor(needed).catch(() => false);
    if (!enough || state.requestId !== viewerRequestId || activeVideoState !== state) return;
    const nextSession = await state.bridge.initializeSession(state.nextFile);
    if (state.requestId !== viewerRequestId || activeVideoState !== state) {
      await state.bridge.clearSession(nextSession).catch(() => null);
      return;
    }
    setVideoCacheUi({
      label: `Preloading next video (${state.nextFile.name})`,
      detail: "Caching the first 20% of the next video.",
      progress: 0
    });
    state.nextTask = state.bridge.prefetch(nextSession, nextPlan.nextVideo20, {
      onProgress: ({ completedBytes, totalBytes }) => {
        if (state.requestId !== viewerRequestId || activeVideoState !== state) return;
        const pct = totalBytes > 0 ? Math.min(100, (completedBytes / totalBytes) * 100) : 100;
        setVideoCacheUi({
          label: `Preloading next video (${state.nextFile.name})`,
          detail: `${formatBytes(completedBytes)} / ${formatBytes(totalBytes)}`,
          progress: pct
        });
      }
    });
    await state.nextTask.promise;
  } catch (error) {
    console.error(error);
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
      detail: "Playback passed 20%, caching 40–80%.",
      doneLabel: "40–80% section cached",
      doneDetail: "The middle 40% is ready."
    });
  }

  if (actions.deleteFirst40 && !state.first40Deleted) {
    state.first40Deleted = true;
    cancelCacheTask(state.tasks.first40);
    await state.bridge.deleteRange(state.session, state.session.plan.first40).catch((error) => console.error(error));
  }

  if (actions.cacheLast20 && !state.stage3Started) {
    state.stage3Started = true;
    void startStagePrefetch(state, "last20", state.session.plan.last20, {
      base: 80,
      width: 20,
      label: "Caching the final 20%",
      detail: "Playback passed 60%, caching 80–100%.",
      doneLabel: "Final 20% cached",
      doneDetail: "The last section is ready."
    });
  }

  if (actions.deleteMiddle40 && !state.middle40Deleted) {
    state.middle40Deleted = true;
    cancelCacheTask(state.tasks.next40);
    await state.bridge.deleteRange(state.session, state.session.plan.next40).catch((error) => console.error(error));
    if (activeVideoState === state) {
      void preloadNextVideo(state);
    }
  }
}

function maybeShowCompletePrompt(force = false) {
  if (!currentViewingFile || !videoCompletePrompt) return;
  const fileId = currentViewingFile.driveFileId;
  if (progressMap[fileId]?.completed) {
    videoCompletePrompt.hidden = true;
    return;
  }
  if (!force && completionPromptDismissedForId === fileId) return;
  videoCompletePrompt.hidden = false;
}

async function handleVideoEnded() {
  maybeShowCompletePrompt(true);
  if (currentViewingFile && viewerVideo && viewerVideo.duration > 0) {
    const dur = Math.floor(viewerVideo.duration);
    void persistVideoProgress(session.user.uid, progressMap, currentViewingFile.driveFileId, {
      watched: dur,
      duration: dur
    }).then(() => {
      if (currentFolder) renderFolder(currentFolder);
    });
  }
  const state = activeVideoState;
  if (!state || state.cacheDisabled || state.finalCacheReleased) return;
  state.finalCacheReleased = true;
  cancelCacheTask(state.tasks.last20);
  await state.bridge.deleteRange(state.session, state.session.plan.last20).catch((error) => console.error(error));
  if (activeVideoState === state) {
    setVideoCacheUi({
      label: "Video completed",
      detail: state.nextFile ? "Current-video cache released. Next-video 20% preload kept ready." : "Current-video cache released.",
      progress: 100,
      percent: "Done"
    });
  }
}

async function prepareSmartVideo(file, requestId) {
  iframeStage.hidden = true;
  viewerFrame.src = "about:blank";
  videoPlayerShell.hidden = false;
  resetVideoControls();
  resetVideoCacheUi();
  videoCacheStatus.hidden = true;
  viewerStatus.textContent = "Connecting to Cloudflare direct stream…";

  await fallbackToProxyStream(file, requestId, "Streaming continuously via Cloudflare Edge.");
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
  await closeViewerMedia();
  if (requestId !== viewerRequestId) return;

  document.getElementById("viewerTitle").textContent = file.name;
  viewerStatus.textContent = "Preparing secure access…";
  viewerModal.hidden = false;
  document.body.classList.add("modal-open");
  renderCompanionMaterials(file);

  try {
    if (isVideoFile(file)) {
      await prepareSmartVideo(file, requestId);
      return;
    }

    viewerFrame.src = `https://drive.google.com/file/d/${encodeURIComponent(file.driveFileId)}/preview`;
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

function collectSubtreeVideos(folderId) {
  const result = [];
  const queue = [folderId];
  const visited = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    for (const item of allItems) {
      if (item.parentFolderId !== id) continue;
      if (item.itemType === "folder") queue.push(item.driveFileId);
      else if (isVideoFile(item)) result.push(item);
    }
  }
  return result;
}

function renderFolderProgress(videos) {
  if (!folderProgressSection) return;
  if (!videos.length) {
    folderProgressSection.hidden = true;
    return;
  }
  const stats = computeVideoStats(videos, progressMap);
  folderProgressSection.hidden = false;
  folderCompletedBadge.textContent = `${stats.completedVideos} / ${stats.totalVideos} completed`;
  folderCompletedText.textContent = `${stats.percentComplete}% complete`;
  folderProgressBar.style.width = `${stats.percentComplete}%`;
  const tier = getBacklogAlarmTier(stats.backlogSeconds, "folder");
  folderBacklogText.style.color = tier.color;
  const folderCard = document.getElementById("folderProgressCard");
  const folderAlarmBadge = document.getElementById("folderAlarmBadge");
  if (folderCard) {
    folderCard.classList.remove("backlog-tier-cleared", "backlog-tier-low", "backlog-tier-moderate", "backlog-tier-high", "backlog-tier-severe", "backlog-tier-critical");
    folderCard.classList.add(`backlog-tier-${tier.key}`);
  }
  if (folderAlarmBadge) {
    folderAlarmBadge.textContent = tier.label;
    folderAlarmBadge.style.color = tier.color;
    folderAlarmBadge.hidden = false;
  }
  document.body.classList.toggle("backlog-critical-glow", tier.key === "critical");
  if (stats.backlogSeconds < 60) {
    folderBacklogText.textContent = "0m backlog · All caught up!";
  } else {
    const at2x = formatBacklogHours(stats.backlogSeconds / 2);
    folderBacklogText.textContent = `${formatBacklogHours(stats.backlogSeconds)} backlog (${at2x} at 2×)`;
  }
  const estNote = stats.estimatedCount > 0 ? " · Run Admin Drive Sync once for exact durations" : "";
  folderProgressNote.textContent = `Watched ${formatBacklogHours(stats.watchedSeconds)} of ${formatBacklogHours(stats.totalDurationSeconds)} total${estNote}`;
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

  const subtreeVideos = collectSubtreeVideos(folder.driveFileId);
  renderFolderProgress(subtreeVideos);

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
      const subVids = collectSubtreeVideos(item.driveFileId);
      const subStats = subVids.length ? computeVideoStats(subVids, progressMap) : null;
      const subMeta = subStats
        ? `${subStats.completedVideos}/${subStats.totalVideos} videos done · ${formatBacklogHours(subStats.backlogSeconds)} backlog`
        : "Folder";
      return `
        <a class="action-card" href="/subject.html?folder=${encodeURIComponent(item.driveFileId)}" aria-label="Open folder ${escapeHtml(item.name)}">
          <span class="action-symbol action-symbol-wide">DIR</span>
          <span class="action-copy"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(subMeta)}</small></span>
          <span class="action-arrow">→</span>
        </a>`;
    }
    const isVid = isVideoFile(item);
    const entry = isVid ? progressMap[item.driveFileId] : null;
    const isCompleted = Boolean(entry?.completed);
    let vidProgressHtml = "";
    if (isVid) {
      const { seconds: dur, isEstimated } = resolveVideoDuration(item, entry);
      const watched = isCompleted ? dur : Math.min(dur, Number(entry?.watched || 0) * ENCODED_SPEED_MULTIPLIER);
      const pct = dur > 0 ? Math.min(100, Math.round((watched / dur) * 100)) : 0;
      const timeLabel = isCompleted
        ? `Completed · ${isEstimated ? "~" : ""}${formatMediaTime(dur)}`
        : (watched >= 10
          ? `${formatMediaTime(watched)} / ${isEstimated ? "~" : ""}${formatMediaTime(dur)} · ${pct}% watched`
          : `Not started · ${isEstimated ? "~" : ""}${formatBacklogHours(dur)}`);
      vidProgressHtml = `
        <div style="margin-top: 8px; max-width: 360px;">
          <div style="background: rgba(255,255,255,0.1); height: 5px; border-radius: 3px; overflow: hidden; margin-bottom: 4px;">
            <div style="background: ${isCompleted ? "#34d399" : "#38bdf8"}; height: 100%; width: ${pct}%; transition: width 0.25s ease;"></div>
          </div>
          <small style="color: ${isCompleted ? "#6ee7b7" : "#94a3b8"};">${escapeHtml(timeLabel)}</small>
        </div>`;
    }
    return `
      <article class="list-item exact-drive-file">
        <div class="list-item-main">
          <div>
            <span class="badge ${isCompleted ? "badge-success" : ""}">${isCompleted ? "✓ Completed" : itemLabel(item)}</span>
          </div>
          <strong>${escapeHtml(item.name)}</strong>
          <small>${escapeHtml((item.path || []).join(" / "))}</small>
          ${vidProgressHtml}
        </div>
        <div class="list-item-actions">
          <button class="button button-secondary button-small" type="button" data-preview-id="${escapeHtml(item.driveFileId)}">${isVid ? (entry?.watched >= 10 && !isCompleted ? "Resume" : "Play video") : "Preview"}</button>
          ${isVid ? `<button class="button ${isCompleted ? "button-secondary" : ""} button-small" type="button" data-toggle-complete-id="${escapeHtml(item.driveFileId)}">${isCompleted ? "✓ Completed" : "Mark complete"}</button>` : ""}
          ${isPdfFile(item) ? `<button class="button button-small" type="button" data-download-id="${escapeHtml(item.driveFileId)}">Download PDF</button>` : ""}
        </div>
      </article>`;
  }).join("");

  content.querySelectorAll("[data-preview-id]").forEach((button) => button.addEventListener("click", () => {
    const file = itemById.get(button.dataset.previewId);
    if (file) void showViewer(file);
  }));

  content.querySelectorAll("[data-toggle-complete-id]").forEach((button) => button.addEventListener("click", async () => {
    const fileId = button.dataset.toggleCompleteId;
    const file = itemById.get(fileId);
    if (!file) return;
    button.disabled = true;
    const currentlyDone = Boolean(progressMap[fileId]?.completed);
    const { rawSeconds: rawDur } = resolveVideoDuration(file, progressMap[fileId]);
    const nextCompleted = !currentlyDone;
    if (!nextCompleted) {
      try { localStorage.removeItem(`pw_prog_${fileId}`); } catch {}
    }
    await persistVideoProgress(session.user.uid, progressMap, fileId, {
      completed: nextCompleted,
      watched: nextCompleted ? rawDur : 0,
      duration: Number(progressMap[fileId]?.duration || file.durationSeconds || 0)
    });
    showToast(!currentlyDone ? "Marked lecture as complete!" : "Marked lecture as incomplete.", "info");
    if (currentFolder) renderFolder(currentFolder);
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

  if (duration > 0 && currentTime / duration >= 0.9) {
    maybeShowCompletePrompt(false);
  }

  const fileId = currentViewingFile.driveFileId;
  const data = {
    fileId,
    title: currentViewingFile.name,
    subject: currentFolder?.name || "Lecture",
    parentFolderId: currentViewingFile.parentFolderId,
    course: session.course,
    time: currentTime,
    duration,
    updatedAt: now
  };

  // Always update local cache immediately; sync to Firestore every 10 seconds
  localStorage.setItem("pw_last_watched", JSON.stringify(data));
  localStorage.setItem(`pw_prog_${fileId}`, String(currentTime));
  const prev = progressMap[fileId] || {};
  progressMap[fileId] = {
    watched: Math.max(currentTime, Number(prev.watched || 0)),
    duration,
    completed: Boolean(prev.completed),
    updatedAt: now
  };

  if (now - lastCloudSyncTime >= 10_000) {
    lastCloudSyncTime = now;
    void persistVideoProgress(session.user.uid, progressMap, fileId, progressMap[fileId]);
    void persistLastWatched(session.user.uid, data);
  }
}

function checkAndResumeProgress() {
  if (!currentViewingFile || !viewerVideo) return;
  const fileId = currentViewingFile.driveFileId;
  const resumeParam = Number(new URLSearchParams(window.location.search).get("resume"));
  const cloudWatched = Number(progressMap[fileId]?.watched || 0);
  const localWatched = Number(localStorage.getItem(`pw_prog_${fileId}`) || 0);
  const savedProg = Math.max(cloudWatched, localWatched);
  const targetTime = resumeParam > 0 ? resumeParam : (savedProg > 10 ? savedProg : 0);

  if (targetTime > 10 && targetTime < (viewerVideo.duration || 99999) - 20) {
    viewerVideo.currentTime = targetTime;
    showToast(`Resumed at ${formatMediaTime(targetTime * ENCODED_SPEED_MULTIPLIER)}`, "info");
  }
}

videoWifiContinue?.addEventListener("click", () => resolveWifiDecision(true));
videoWifiCancel?.addEventListener("click", () => resolveWifiDecision(false));
videoBack10.addEventListener("click", () => seekVideo(-10));
videoForward10.addEventListener("click", () => seekVideo(10));
videoSpeed.addEventListener("change", () => applyVideoSpeed(videoSpeed.value));
viewerVideo.addEventListener("timeupdate", () => {
  updateVideoTime();
  saveCurrentProgress();
  void updateSmartCachePlayback();
});
viewerVideo.addEventListener("loadedmetadata", () => {
  applyVideoSpeed(videoSpeed.value || DEFAULT_UI_SPEED);
  updateVideoTime();
  checkAndResumeProgress();
});
viewerVideo.addEventListener("play", () => {
  applyVideoSpeed(videoSpeed.value || DEFAULT_UI_SPEED);
  updatePlayPauseIcon();
  showCustomControlsTemporarily();
});
viewerVideo.addEventListener("pause", () => {
  updatePlayPauseIcon();
  clearTimeout(playerControlsHideTimer);
  customPlayerBar?.classList.remove("controls-hidden");
});
viewerVideo.addEventListener("progress", updateVideoTime);

customPlayPauseBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (viewerVideo.paused) void viewerVideo.play().catch(() => {});
  else viewerVideo.pause();
});
const videoTouchShield = document.getElementById("videoTouchShield");
const videoWatermark = document.getElementById("videoWatermark");
let watermarkTimer = null;
function repositionVideoWatermark() {
  if (!videoWatermark || viewerModal.hidden) return;
  const lid = session?.profile?.loginId || session?.user?.email?.split("@")[0] || "STUDENT";
  const uname = session?.profile?.name ? ` · ${session.profile.name}` : "";
  videoWatermark.textContent = `${lid}${uname}`;
  videoWatermark.hidden = false;
  const topPct = 10 + Math.floor(Math.random() * 68);
  const leftPct = 6 + Math.floor(Math.random() * 58);
  videoWatermark.style.top = `${topPct}%`;
  videoWatermark.style.left = `${leftPct}%`;
}
function startVideoWatermark() {
  if (watermarkTimer) clearInterval(watermarkTimer);
  repositionVideoWatermark();
  watermarkTimer = setInterval(repositionVideoWatermark, 12000);
}
function stopVideoWatermark() {
  if (watermarkTimer) { clearInterval(watermarkTimer); watermarkTimer = null; }
  if (videoWatermark) videoWatermark.hidden = true;
}
viewerVideo.addEventListener("play", startVideoWatermark);
viewerVideo.addEventListener("ended", stopVideoWatermark);
document.addEventListener("keyup", (event) => {
  if (viewerModal.hidden) return;
  if (event.key === "PrintScreen") {
    const vc = document.getElementById("videoContainer");
    vc?.classList.add("video-blurred");
    setTimeout(() => vc?.classList.remove("video-blurred"), 2500);
  }
});
document.addEventListener("visibilitychange", () => {
  const vc = document.getElementById("videoContainer");
  if (!vc || viewerModal.hidden) return;
  if (document.hidden) {
    if (!viewerVideo.paused) viewerVideo.pause();
    vc.classList.add("video-blurred");
  } else {
    vc.classList.remove("video-blurred");
  }
});
const toggleVideoPlayback = () => {
  if (isPlayerLocked) return;
  if (viewerVideo.paused) void viewerVideo.play().catch(() => {});
  else viewerVideo.pause();
  showCustomControlsTemporarily();
};
videoTouchShield?.addEventListener("click", toggleVideoPlayback);
viewerVideo.addEventListener("click", toggleVideoPlayback);

// Block long-press download menu, right-click save, and drag/save shortcuts on video stage
const blockVideoSaveGesture = (event) => {
  event.preventDefault();
  event.stopPropagation();
  return false;
};
[document.getElementById("videoContainer"), videoTouchShield, viewerVideo].forEach((el) => {
  if (!el) return;
  el.addEventListener("contextmenu", blockVideoSaveGesture);
  el.addEventListener("dragstart", blockVideoSaveGesture);
  el.addEventListener("selectstart", blockVideoSaveGesture);
});
document.addEventListener("keydown", (event) => {
  if (viewerModal.hidden) return;
  if ((event.ctrlKey || event.metaKey) && String(event.key || "").toLowerCase() === "s") {
    event.preventDefault();
  }
});
customBack10Btn?.addEventListener("click", (e) => { e.stopPropagation(); seekVideo(-10); showCustomControlsTemporarily(); });
customFwd10Btn?.addEventListener("click", (e) => { e.stopPropagation(); seekVideo(10); showCustomControlsTemporarily(); });
customSpeedSelect?.addEventListener("change", (e) => { e.stopPropagation(); applyVideoSpeed(customSpeedSelect.value); showCustomControlsTemporarily(); });
customSeekBar?.addEventListener("input", () => {
  isScrubbingSeekBar = true;
  const rawDur = viewerVideo.duration || 0;
  if (rawDur > 0 && Number.isFinite(rawDur)) {
    const previewRaw = (Number(customSeekBar.value) / 1000) * rawDur;
    const label = `${formatMediaTime(previewRaw * ENCODED_SPEED_MULTIPLIER)} / ${formatMediaTime(rawDur * ENCODED_SPEED_MULTIPLIER)}`;
    videoTime.textContent = label;
    if (customPlayerTime) customPlayerTime.textContent = label;
  }
});
customSeekBar?.addEventListener("change", () => {
  const rawDur = viewerVideo.duration || 0;
  if (rawDur > 0 && Number.isFinite(rawDur)) {
    viewerVideo.currentTime = (Number(customSeekBar.value) / 1000) * rawDur;
  }
  isScrubbingSeekBar = false;
  updateVideoTime();
  showCustomControlsTemporarily();
});
customMuteBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  viewerVideo.muted = !viewerVideo.muted;
  customMuteBtn.textContent = viewerVideo.muted || viewerVideo.volume === 0 ? "🔇" : "🔊";
});
customVolumeBar?.addEventListener("input", () => {
  const vol = Number(customVolumeBar.value);
  viewerVideo.volume = vol;
  viewerVideo.muted = vol === 0;
  if (customMuteBtn) customMuteBtn.textContent = vol === 0 ? "🔇" : "🔊";
});
customFullscreenBtn?.addEventListener("click", async (e) => {
  e.stopPropagation();
  const vc = document.getElementById("videoContainer");
  if (!vc) return;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else if (vc.requestFullscreen) {
      await vc.requestFullscreen();
    } else if (vc.webkitRequestFullscreen) {
      vc.webkitRequestFullscreen();
    }
  } catch (err) {
    console.warn("Fullscreen toggle failed:", err);
  }
});
function syncFullscreenUi() {
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  const vc = document.getElementById("videoContainer");
  if (vc) vc.classList.toggle("is-fullscreen", isFs);
  if (customFullscreenBtn) {
    customFullscreenBtn.textContent = isFs ? "✕" : "⛶";
  }
  showCustomControlsTemporarily();
}
document.addEventListener("fullscreenchange", syncFullscreenUi);
document.addEventListener("webkitfullscreenchange", syncFullscreenUi);
document.getElementById("videoContainer")?.addEventListener("mousemove", showCustomControlsTemporarily);
document.getElementById("videoContainer")?.addEventListener("touchstart", showCustomControlsTemporarily, { passive: true });
customPlayerBar?.addEventListener("click", (e) => e.stopPropagation());

videoMarkCompleteBtn?.addEventListener("click", async () => {
  if (!currentViewingFile) return;
  const fileId = currentViewingFile.driveFileId;
  const dur = Math.floor(viewerVideo.duration || progressMap[fileId]?.duration || currentViewingFile.durationSeconds || 0);
  await persistVideoProgress(session.user.uid, progressMap, fileId, {
    completed: true,
    watched: dur,
    duration: dur
  });
  if (videoCompletePrompt) videoCompletePrompt.hidden = true;
  showToast("Lecture marked as complete!", "info");
  if (currentFolder) renderFolder(currentFolder);
});

videoDismissCompleteBtn?.addEventListener("click", () => {
  if (currentViewingFile) completionPromptDismissedForId = currentViewingFile.driveFileId;
  if (videoCompletePrompt) videoCompletePrompt.hidden = true;
});
viewerVideo.addEventListener("ended", () => void handleVideoEnded());
viewerVideo.addEventListener("error", () => {
  if (viewerModal.hidden || !viewerVideo.getAttribute("src")) return;
  const mediaErr = viewerVideo.error;
  const codeMsg = mediaErr ? ` (code ${mediaErr.code})` : "";
  viewerStatus.textContent = `Video stream error${codeMsg}. Retrying or check network…`;
  const state = activeVideoState;
  if (state) {
    void fallbackToProxyStream(state.file, state.requestId, "Reconnecting stream…");
  }
});

// Mobile Touch Gestures & Screen Lock
const videoContainer = document.getElementById("videoContainer");
const seekOverlayLeft = document.getElementById("seekOverlayLeft");
const seekOverlayRight = document.getElementById("seekOverlayRight");
const playerLockOverlay = document.getElementById("playerLockOverlay");
const videoLockBtn = document.getElementById("videoLockBtn");
const videoReloadBtn = document.getElementById("videoReloadBtn");
videoReloadBtn?.addEventListener("click", () => {
  if (!currentViewingFile) return;
  void showViewer(currentViewingFile);
});
const videoSmoothBufferBtn = document.getElementById("videoSmoothBufferBtn");
videoSmoothBufferBtn?.addEventListener("click", () => {
  if (!currentViewingFile) return;
  void startSmoothBufferMode(currentViewingFile);
});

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

document.getElementById("closeViewerModal")?.addEventListener("click", () => void closeViewer());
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
