export const VIDEO_CACHE_DB_NAME = "pirated-web-video-cache-v1";
export const VIDEO_CACHE_DB_VERSION = 1;
export const VIDEO_CACHE_PIECE_BYTES = 4 * 1024 * 1024;
export const VIDEO_WIFI_WARNING_BYTES = 500 * 1024 * 1024;
export const VIDEO_CACHE_STALE_MS = 24 * 60 * 60 * 1000;
export const VIDEO_CACHE_SAFETY_BYTES = 8 * 1024 * 1024;

export function clampUnitFraction(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1, Math.max(0, parsed));
}

export function byteBoundary(size, fraction) {
  const total = Math.max(0, Math.floor(Number(size) || 0));
  if (!total) return 0;
  const bounded = clampUnitFraction(fraction);
  return Math.min(total, Math.max(0, Math.ceil(total * bounded)));
}

export function createVideoCachePlan(size) {
  const total = Math.max(0, Math.floor(Number(size) || 0));
  if (!total) throw new Error("Video size is required for staged caching.");

  const MAX_START_BYTES = 10 * 1024 * 1024;  // Max 10 MB before playback starts
  const MAX_STAGE_BYTES = 40 * 1024 * 1024;  // Max 40 MB per rolling cache window for huge videos

  const rawAt20 = Math.max(1, byteBoundary(total, 0.20));
  const rawAt40 = Math.max(rawAt20, byteBoundary(total, 0.40));
  const rawAt80 = Math.max(rawAt40, byteBoundary(total, 0.80));

  const startBytes = Math.min(rawAt20, MAX_START_BYTES);
  const firstEnd = Math.min(rawAt40, MAX_STAGE_BYTES);
  const nextEnd = Math.min(rawAt80, firstEnd + MAX_STAGE_BYTES);
  const lastStart = Math.max(nextEnd, total - MAX_STAGE_BYTES);

  return Object.freeze({
    size: total,
    startPlaybackAtBytes: startBytes,
    first40: Object.freeze({ start: 0, end: firstEnd - 1 }),
    next40: Object.freeze({ start: firstEnd, end: Math.max(firstEnd, nextEnd - 1) }),
    last20: Object.freeze({ start: lastStart, end: total - 1 }),
    nextVideo20: Object.freeze({ start: 0, end: startBytes - 1 })
  });
}

export function rangeLength(range) {
  if (!range) return 0;
  const start = Math.max(0, Math.floor(Number(range.start) || 0));
  const end = Math.max(-1, Math.floor(Number(range.end) || -1));
  return end >= start ? end - start + 1 : 0;
}

export function splitRangeIntoPieces(range, pieceBytes = VIDEO_CACHE_PIECE_BYTES) {
  const length = rangeLength(range);
  if (!length) return [];
  const chunk = Math.max(64 * 1024, Math.floor(Number(pieceBytes) || VIDEO_CACHE_PIECE_BYTES));
  const result = [];
  let cursor = Math.max(0, Math.floor(Number(range.start) || 0));
  const end = Math.floor(Number(range.end));
  while (cursor <= end) {
    const pieceEnd = Math.min(end, cursor + chunk - 1);
    result.push({ start: cursor, end: pieceEnd });
    cursor = pieceEnd + 1;
  }
  return result;
}

export function playbackCacheActions(fraction) {
  const progress = clampUnitFraction(fraction);
  return Object.freeze({
    cacheNext40: progress >= 0.20,
    deleteFirst40: progress >= 0.40,
    cacheLast20: progress >= 0.60,
    deleteMiddle40: progress >= 0.90,
    preloadNext20: progress >= 0.90
  });
}

export function parseVideoRangeHeader(value, size) {
  const total = Math.max(0, Math.floor(Number(size) || 0));
  if (!total) return null;
  const text = String(value || "").trim();
  if (!text) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(text);
  if (!match || (!match[1] && !match[2])) return { invalid: true };

  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - Math.floor(suffix));
    end = total - 1;
  } else {
    start = Math.floor(Number(match[1]));
    if (!Number.isFinite(start) || start < 0) return { invalid: true };
    if (start >= total) return { unsatisfiable: true };
    end = match[2] ? Math.floor(Number(match[2])) : total - 1;
    if (!Number.isFinite(end) || end < start) return { invalid: true };
    end = Math.min(end, total - 1);
  }
  return { start, end };
}

export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = value / 1024;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  const digits = amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  return `${amount.toFixed(digits)} ${units[index]}`;
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function videoCacheOwnerKey(uid) {
  return sha256Hex(`owner|${String(uid || "")}`);
}

export async function videoCacheKey(uid, file) {
  const version = file?.modifiedTime || file?.createdTime || file?.size || "unknown";
  return sha256Hex(`video|${String(uid || "")}|${String(file?.driveFileId || "")}|${String(version)}|${String(file?.size || "")}`);
}

export function virtualVideoUrl(cacheKey) {
  if (!/^[a-f0-9]{64}$/i.test(String(cacheKey || ""))) throw new Error("Invalid video cache key.");
  return `/__pw_video__/${cacheKey}`;
}

export async function estimateAvailableStorage() {
  if (!navigator?.storage?.estimate) return null;
  const result = await navigator.storage.estimate();
  const quota = Number(result?.quota || 0);
  const usage = Number(result?.usage || 0);
  if (!quota) return null;
  return Math.max(0, quota - usage);
}

export async function hasStorageFor(bytes, safetyBytes = VIDEO_CACHE_SAFETY_BYTES) {
  const needed = Math.max(0, Number(bytes) || 0) + Math.max(0, Number(safetyBytes) || 0);
  const available = await estimateAvailableStorage().catch(() => null);
  return available === null ? true : available >= needed;
}

function workerTarget() {
  return navigator.serviceWorker?.controller || null;
}

async function waitForController(timeoutMs = 5000) {
  if (navigator.serviceWorker?.controller) return navigator.serviceWorker.controller;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker?.removeEventListener("controllerchange", onChange);
      reject(new Error("The smart video cache did not become active."));
    }, timeoutMs);
    function onChange() {
      if (!navigator.serviceWorker?.controller) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
      resolve(navigator.serviceWorker.controller);
    }
    navigator.serviceWorker?.addEventListener("controllerchange", onChange);
  });
}

function postWorkerCommand(target, message, timeoutMs = 12000) {
  if (!target) return Promise.reject(new Error("Smart video cache worker is unavailable."));
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error("Smart video cache request timed out."));
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      const payload = event.data || {};
      if (payload.type === "progress") return;
      clearTimeout(timer);
      channel.port1.close();
      if (payload.ok === false) reject(new Error(payload.error || "Smart video cache request failed."));
      else resolve(payload);
    };
    target.postMessage(message, [channel.port2]);
  });
}

export class VideoCacheBridge {
  constructor({ uid, ticketProvider }) {
    if (!uid) throw new Error("A signed-in user is required for smart video caching.");
    if (typeof ticketProvider !== "function") throw new Error("A Drive ticket provider is required.");
    this.uid = uid;
    this.ticketProvider = ticketProvider;
    this.ownerKeyPromise = videoCacheOwnerKey(uid);
    this.sessions = new Map();
    this.worker = null;
    this.messageHandler = (event) => this.handleWorkerMessage(event);
  }

  static supported() {
    return typeof navigator !== "undefined"
      && "serviceWorker" in navigator
      && typeof indexedDB !== "undefined"
      && typeof crypto !== "undefined"
      && typeof crypto.subtle?.digest === "function";
  }

  async initialize() {
    if (!VideoCacheBridge.supported()) throw new Error("This browser does not support the smart video cache.");
    navigator.serviceWorker.addEventListener("message", this.messageHandler);
    let reg = await navigator.serviceWorker.getRegistration("/").catch(() => null);
    if (!reg) {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    }
    await navigator.serviceWorker.ready;
    this.worker = workerTarget() || await waitForController();
    return this;
  }

  destroy() {
    navigator.serviceWorker?.removeEventListener("message", this.messageHandler);
    this.sessions.clear();
  }

  async handleWorkerMessage(event) {
    const data = event.data || {};
    if (data.type !== "PW_VIDEO_NEED_TICKET") return;
    const port = event.ports?.[0];
    if (!port) return;
    const session = this.sessions.get(String(data.cacheKey || ""));
    if (!session) {
      port.postMessage({ ok: false, error: "No active page can refresh this video session." });
      return;
    }
    try {
      const ticket = await this.ticketProvider(session.file);
      session.ticket = ticket;
      port.postMessage({
        ok: true,
        ticketUrl: ticket.url,
        expiresIn: Number(ticket.expiresIn || 300)
      });
    } catch (error) {
      port.postMessage({ ok: false, error: error.message || "The secure video ticket could not be refreshed." });
    }
  }

  async initializeSession(file) {
    const size = Math.max(0, Math.floor(Number(file?.size) || 0));
    if (!size) throw new Error("This video has no indexed file size, so staged caching cannot be calculated safely.");
    const [cacheKey, ownerKey, ticket] = await Promise.all([
      videoCacheKey(this.uid, file),
      this.ownerKeyPromise,
      this.ticketProvider(file)
    ]);
    const plan = createVideoCachePlan(size);
    const session = {
      cacheKey,
      ownerKey,
      file,
      size,
      mimeType: ticket.mimeType || file.mimeType || "video/mp4",
      plan,
      virtualUrl: virtualVideoUrl(cacheKey),
      ticket
    };
    this.sessions.set(cacheKey, session);
    await postWorkerCommand(this.worker, {
      type: "PW_VIDEO_INIT",
      cacheKey,
      ownerKey,
      fileId: file.driveFileId,
      size,
      mimeType: session.mimeType,
      modifiedTime: file.modifiedTime || null,
      ticketUrl: ticket.url,
      expiresIn: Number(ticket.expiresIn || 300),
      pieceBytes: VIDEO_CACHE_PIECE_BYTES,
      plan
    });
    return session;
  }

  prefetch(session, range, { onProgress, signal } = {}) {
    const worker = this.worker;
    const requestId = `${session.cacheKey.slice(0, 12)}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let settled = false;
    let rejectPromise;
    const channel = new MessageChannel();
    const promise = new Promise((resolve, reject) => {
      rejectPromise = reject;
      channel.port1.onmessage = (event) => {
        const payload = event.data || {};
        if (payload.type === "progress") {
          onProgress?.(payload);
          return;
        }
        if (settled) return;
        settled = true;
        channel.port1.close();
        if (payload.ok === false) reject(new Error(payload.error || "Video caching failed."));
        else resolve(payload);
      };
      worker.postMessage({
        type: "PW_VIDEO_PREFETCH",
        requestId,
        cacheKey: session.cacheKey,
        start: range.start,
        end: range.end
      }, [channel.port2]);
    });

    const cancel = () => {
      if (settled) return;
      settled = true;
      worker.postMessage({ type: "PW_VIDEO_CANCEL", requestId });
      channel.port1.close();
      const error = new DOMException("Video caching cancelled.", "AbortError");
      rejectPromise?.(error);
    };

    if (signal) {
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    }
    return { requestId, promise, cancel };
  }

  async deleteRange(session, range) {
    return postWorkerCommand(this.worker, {
      type: "PW_VIDEO_DELETE_RANGE",
      cacheKey: session.cacheKey,
      start: range.start,
      end: range.end
    });
  }

  async clearSession(session) {
    if (!session?.cacheKey) return;
    this.sessions.delete(session.cacheKey);
    return postWorkerCommand(this.worker, {
      type: "PW_VIDEO_CLEAR_SESSION",
      cacheKey: session.cacheKey
    }).catch(() => null);
  }
}

async function postToAnyVideoWorker(message) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  const registration = await navigator.serviceWorker.getRegistration("/").catch(() => null);
  const target = navigator.serviceWorker.controller || registration?.active || registration?.waiting || registration?.installing;
  if (!target) return false;
  await postWorkerCommand(target, message, 8000).catch(() => null);
  return true;
}

function deleteVideoCacheDatabase() {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve();
    const request = indexedDB.deleteDatabase(VIDEO_CACHE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

export async function clearAllVideoCache() {
  const messaged = await postToAnyVideoWorker({ type: "PW_VIDEO_CLEAR_ALL" }).catch(() => false);
  if (!messaged) await deleteVideoCacheDatabase();
}
