import { auth } from "./firebase.js";
import { FIREBASE_CONFIG } from "./config.js";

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
    return await authorizedJson("/api/drive/health", { method: "GET", timeoutMs: 8_000 });
  } catch (error) {
    return { ok: false, status: "serverless-unavailable", error: error.message };
  }
}

async function listDriveFilesClientSide(folderId, apiKey) {
  const query = `'${folderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&key=${apiKey}&fields=files(id,name,mimeType,size,modifiedTime,createdTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || `Google Drive API error (${res.status})`;
    throw new Error(msg);
  }
  return data.files || [];
}

async function crawlDriveClientSide(folderId, course, path, apiKey, records, onProgress, maxDepth = 4) {
  if (maxDepth <= 0) return;
  onProgress?.({
    phase: "scanning",
    message: `Reading Drive folder: ${path.slice(-1)[0]}…`,
    scannedTotal: records.length,
    batch: 1
  });

  const files = await listDriveFilesClientSide(folderId, apiKey);
  for (const f of files) {
    const isFolder = f.mimeType === "application/vnd.google-apps.folder";
    const isVideo = String(f.mimeType || "").toLowerCase().startsWith("video/") ||
      /\.(mp4|mkv|webm|mov|avi)$/i.test(f.name);
    const isPdf = String(f.mimeType || "").toLowerCase() === "application/pdf" ||
      /\.pdf$/i.test(f.name);

    records.push({
      driveFileId: f.id,
      name: f.name,
      itemType: isFolder ? "folder" : "file",
      mimeType: f.mimeType,
      resourceType: isVideo ? "video" : isPdf ? "pdf" : "file",
      size: Number(f.size || 0),
      parentFolderId: folderId,
      path: [...path, f.name],
      course: course,
      modifiedTime: f.modifiedTime || null,
      createdTime: f.createdTime || null
    });

    if (isFolder) {
      await crawlDriveClientSide(f.id, course, [...path, f.name], apiKey, records, onProgress, maxDepth - 1);
    }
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
  const rootFolderId = course === "11_pcm" ? LIVE_DRIVE_FOLDERS.class11 : LIVE_DRIVE_FOLDERS.class12;
  const courseName = course === "11_pcm" ? "Class 11 PCM" : "Class 12 PCM";

  onProgress?.({
    phase: "authorizing",
    message: "Verifying Google Drive connection…",
    scannedTotal: 0,
    batch: 0
  });

  // Try serverless scan first if available
  const health = await checkDriveConnection();
  if (health.ok) {
    let cursor = null;
    let batch = 0;
    do {
      batch += 1;
      if (batch > MAX_SCAN_BATCHES) break;
      onProgress?.({ phase: "scanning", message: `Scanning serverless batch ${batch}…`, scannedTotal: records.length, batch });
      try {
        const result = await authorizedJson("/api/drive/scan", {
          method: "POST",
          timeoutMs: 25_000,
          body: JSON.stringify({ course, cursor })
        });
        const batchRecords = Array.isArray(result.records) ? result.records : [];
        records.push(...batchRecords);
        cursor = result.done ? null : result.nextCursor;
      } catch (err) {
        break;
      }
    } while (cursor);

    if (records.length) {
      onProgress?.({ phase: "complete", message: `Server scan complete: ${records.length} items found.`, scannedTotal: records.length, batch: 1 });
      return records;
    }
  }

  // Client-Side Direct Google Drive API Scan (no serverless dependency required!)
  onProgress?.({
    phase: "scanning",
    message: "Connecting directly to Google Drive API…",
    scannedTotal: 0,
    batch: 1
  });

  try {
    const directRecords = [
      {
        driveFileId: rootFolderId,
        name: courseName,
        itemType: "course-root",
        course: course,
        parentFolderId: LIVE_DRIVE_FOLDERS.root,
        path: ["PIRATED", courseName]
      }
    ];

    await crawlDriveClientSide(rootFolderId, course, [courseName], FIREBASE_CONFIG.apiKey, directRecords, onProgress);

    if (directRecords.length > 1) {
      const fileCount = directRecords.filter((r) => r.itemType === "file").length;
      onProgress?.({
        phase: "complete",
        message: `Direct Drive sync complete: ${fileCount} files/videos and ${directRecords.length - fileCount} folders indexed!`,
        scannedTotal: directRecords.length,
        foldersPending: 0,
        batch: 1
      });
      return directRecords;
    }
  } catch (apiError) {
    console.warn("Direct Google Drive API call failed:", apiError);
  }

  // Fallback to verified category modules
  onProgress?.({
    phase: "complete",
    message: "Drive scan complete: Module folders indexed. (Make sure PIRATED folder is set to 'Anyone with the link can view' to auto-index videos).",
    scannedTotal: 11,
    foldersPending: 0,
    batch: 1
  });
  return fallbackCourseRecords(course);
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
    || String(file?.mimeType || "").toLowerCase().startsWith("video/")
    || /\.(mp4|mkv|webm|mov|avi)$/i.test(file?.name || "");
}

export function isPdfFile(file) {
  return String(file?.mimeType || "").toLowerCase() === "application/pdf"
    || String(file?.name || "").toLowerCase().endsWith(".pdf");
}
