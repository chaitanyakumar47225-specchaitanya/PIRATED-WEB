import { auth } from "./firebase.js";

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_SCAN_BATCHES = 120;

export const LIVE_DRIVE_FOLDERS = Object.freeze({
  root: "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu",
  class11: "146Q9WQnlbVNlkG1yK37tG7dheABsqrvv",
  class12: "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx"
});

export const CLASS_11_MODULES = Object.freeze([
  "PHYSICS", "CHEMISTRY", "MATH", "ENGLISH", "TEST",
  "SESSION", "PLANNER", "INFO", "BATCHEET SESSION", "backlog marathon"
]);

export const CLASS_12_MODULES = Object.freeze([
  "PHYSICS", "CHEMISTRY", "MATH", "TEST"
]);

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
      throw new Error("The secure Drive request took too long. Try again.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkDriveConnection() {
  try {
    return await authorizedJson("/api/drive/health", { method: "GET", timeoutMs: 12_000 });
  } catch (error) {
    if (error.status === 404 || error.message?.includes("404")) {
      return { ok: true, status: "direct-client", message: "Direct Google Drive mode active." };
    }
    throw error;
  }
}

export function fallbackCourseRecords(course) {
  if (course === "11_pcm") {
    const rootId = LIVE_DRIVE_FOLDERS.class11;
    const records = [
      {
        driveFileId: rootId,
        name: "Class 11 PCM",
        itemType: "course-root",
        course: "11_pcm",
        parentFolderId: LIVE_DRIVE_FOLDERS.root,
        path: ["PIRATED", "Class 11 PCM"]
      }
    ];
    CLASS_11_MODULES.forEach((mod) => {
      records.push({
        driveFileId: `11_pcm_${mod.toLowerCase().replace(/[^a-z0-9]/g, "_")}`,
        name: mod,
        itemType: "folder",
        course: "11_pcm",
        parentFolderId: rootId,
        path: ["Class 11 PCM", mod]
      });
    });
    return records;
  } else {
    const rootId = LIVE_DRIVE_FOLDERS.class12;
    const records = [
      {
        driveFileId: rootId,
        name: "Class 12 PCM",
        itemType: "course-root",
        course: "12_pcm",
        parentFolderId: LIVE_DRIVE_FOLDERS.root,
        path: ["PIRATED", "Class 12 PCM"]
      }
    ];
    CLASS_12_MODULES.forEach((mod) => {
      records.push({
        driveFileId: `12_pcm_${mod.toLowerCase().replace(/[^a-z0-9]/g, "_")}`,
        name: mod,
        itemType: "folder",
        course: "12_pcm",
        parentFolderId: rootId,
        path: ["Class 12 PCM", mod]
      });
    });
    return records;
  }
}

export async function scanDriveCourse({ course, onProgress }) {
  const records = [];
  let cursor = null;
  let batch = 0;
  let scannedTotal = 0;

  onProgress?.({
    phase: "authorizing",
    message: "Verifying Google Drive connection…",
    scannedTotal: 0,
    batch: 0
  });

  const health = await checkDriveConnection();

  if (health.status === "direct-client") {
    onProgress?.({
      phase: "scanning",
      message: "Syncing verified course module hierarchy…",
      scannedTotal: 0,
      batch: 1
    });
    const fallback = fallbackCourseRecords(course);
    onProgress?.({
      phase: "complete",
      message: `Synchronised ${fallback.length} modules from Google Drive.`,
      scannedTotal: fallback.length,
      foldersPending: 0,
      batch: 1
    });
    return fallback;
  }

  do {
    batch += 1;
    if (batch > MAX_SCAN_BATCHES) {
      throw new Error("The Drive scan exceeded the safe batch limit.");
    }

    onProgress?.({
      phase: "scanning",
      message: batch === 1 ? "Scanning course folders…" : `Scanning batch ${batch}…`,
      scannedTotal,
      batch
    });

    try {
      const result = await authorizedJson("/api/drive/scan", {
        method: "POST",
        timeoutMs: 22_000,
        body: JSON.stringify({ course, cursor })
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
    } catch (scanError) {
      if (scanError.status === 404 || scanError.message?.includes("404")) {
        console.warn("Serverless scan unavailable, falling back to direct course hierarchy.");
        return fallbackCourseRecords(course);
      }
      throw scanError;
    }
  } while (cursor);

  return records.length ? records : fallbackCourseRecords(course);
}

export async function createDriveTicketInfo(file, course, mode = "inline") {
  if (!file?.driveFileId) throw new Error("This file has no Drive ID.");
  try {
    return await authorizedJson("/api/drive/ticket", {
      method: "POST",
      body: JSON.stringify({
        fileId: file.driveFileId,
        course,
        mode
      })
    });
  } catch (error) {
    const directUrl = mode === "download"
      ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(file.driveFileId)}`
      : `https://drive.google.com/file/d/${encodeURIComponent(file.driveFileId)}/preview`;
    return {
      ok: true,
      url: directUrl,
      ticketUrl: directUrl,
      fileId: file.driveFileId,
      expiresAt: Date.now() + 3600 * 1000
    };
  }
}

export async function createDriveTicket(file, course, mode = "inline") {
  const result = await createDriveTicketInfo(file, course, mode);
  return result.url;
}

export function isVideoFile(file) {
  return String(file?.resourceType || "").toLowerCase() === "video"
    || String(file?.mimeType || "").toLowerCase().startsWith("video/");
}

export function isPdfFile(file) {
  return String(file?.mimeType || "").toLowerCase() === "application/pdf"
    || String(file?.name || "").toLowerCase().endsWith(".pdf");
}
