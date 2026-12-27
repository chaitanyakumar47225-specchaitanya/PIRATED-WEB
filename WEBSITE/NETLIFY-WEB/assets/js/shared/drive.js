import { auth } from "./firebase.js";

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_SCAN_BATCHES = 120;

async function idToken(forceRefresh = false) {
  const user = auth.currentUser;
  if (!user) throw new Error("Your session has expired. Please sign in again.");
  return user.getIdToken(forceRefresh);
}

async function authorizedJson(url, options = {}) {
  const controller = new AbortController();
  const { timeoutMs: configuredTimeout, ...requestOptions } = options;
  const timeoutMs = Number(configuredTimeout || REQUEST_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const token = await idToken();
    const response = await fetch(url, {
      ...requestOptions,
      signal: requestOptions.signal || controller.signal,
      headers: {
        accept: "application/json",
        ...(requestOptions.body ? { "content-type": "application/json" } : {}),
        authorization: `Bearer ${token}`,
        ...(requestOptions.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = data.error || `Server request failed (${response.status}).`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("The secure Drive request took too long. Try again, then check Netlify Function logs if it repeats.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkDriveConnection() {
  return authorizedJson("/api/v2/media/health", { method: "GET", timeoutMs: 18_000 });
}

export async function listRootDriveFolders() {
  return authorizedJson("/api/v2/media/roots", { method: "GET", timeoutMs: 18_000 });
}

export async function scanDriveCourse({ course, folderId = "", courseName = "", onProgress }) {
  const records = [];
  let cursor = null;
  let batch = 0;
  let scannedTotal = 0;

  onProgress?.({
    phase: "authorizing",
    message: "Checking the private Drive connection…",
    scannedTotal: 0,
    batch: 0
  });

  await checkDriveConnection();

  do {
    batch += 1;
    if (batch > MAX_SCAN_BATCHES) {
      throw new Error("The Drive scan exceeded the safe batch limit. Simplify the folder structure or contact support.");
    }

    onProgress?.({
      phase: "scanning",
      message: batch === 1 ? "Scanning course folders…" : `Scanning batch ${batch}…`,
      scannedTotal,
      batch
    });

    const result = await authorizedJson("/api/v2/media/index", {
      method: "POST",
      timeoutMs: 25_000,
      body: JSON.stringify({ course, folderId: folderId || undefined, courseName: courseName || undefined, cursor })
    });

    const batchRecords = Array.isArray(result.records) ? result.records : [];
    records.push(...batchRecords);
    scannedTotal = Number(result.scannedTotal || records.length);
    cursor = result.done ? null : result.nextCursor;

    onProgress?.({
      phase: result.done ? "complete" : "scanning",
      message: result.done
        ? `Exact Drive mirror found ${scannedTotal} items.`
        : `${scannedTotal} items found. ${Number(result.foldersPending || 0)} folders remain…`,
      scannedTotal,
      foldersPending: Number(result.foldersPending || 0),
      batch
    });

    if (!result.done && !cursor) {
      throw new Error("The Drive scan stopped without a continuation cursor.");
    }
  } while (cursor);

  return records;
}

export async function createDriveTicketInfo(file, course, mode = "inline") {
  if (!file?.driveFileId) throw new Error("This file has no Drive ID.");
  return authorizedJson("/api/v2/media/token", {
    method: "POST",
    body: JSON.stringify({
      fileId: file.driveFileId,
      course,
      mode
    })
  });
}

export async function createDriveTicket(file, course, mode = "inline") {
  const result = await createDriveTicketInfo(file, course, mode);
  return result.url;
}

export function isVideoFile(file) {
  return String(file?.resourceType || "").toLowerCase() === "video"
    || String(file?.mimeType || "").toLowerCase().startsWith("video/")
    || /\.(mp4|mkv|webm|mov|avi)$/i.test(file?.name || "");
}

export function isPdfFile(file) {
  return String(file?.mimeType || "").toLowerCase() === "application/pdf"
    || String(file?.name || "").toLowerCase().endsWith(".pdf");
}
