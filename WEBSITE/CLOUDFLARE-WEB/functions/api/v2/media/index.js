import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  getGoogleAccessToken,
  getServiceAccount,
  jsonResponse,
  checkMinApkVersion
} from "../../../../lib/google-auth.js";

const BATCH_TIME_BUDGET_MS = 4500;
const BATCH_MAX_RECORDS = 400;
const BATCH_MAX_SUBREQUESTS = 35; // Safely under Cloudflare Free plan's 50 subrequests/invocation limit
const MAX_DEPTH = 8;

async function driveQuery(q, accessToken, pageToken = "", subrequestCounter = null) {
  if (subrequestCounter) subrequestCounter.count += 1;
  const params = new URLSearchParams({
    q,
    fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,videoMediaMetadata(durationMillis))",
    pageSize: "1000",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true"
  });
  if (pageToken) params.set("pageToken", pageToken);

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { authorization: `Bearer ${accessToken}` }
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `Google Drive API error (${res.status})`);
  }
  return data;
}

async function listAllChildren(folderId, accessToken, subrequestCounter) {
  const all = [];
  let pageToken = "";
  const q = `'${folderId}' in parents and trashed = false`;
  do {
    const data = await driveQuery(q, accessToken, pageToken, subrequestCounter);
    if (Array.isArray(data.files)) all.push(...data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken && subrequestCounter.count < BATCH_MAX_SUBREQUESTS);
  return all;
}

async function resolveCourseFolderId(course, accessToken, env, subrequestCounter) {
  if (String(course || "").startsWith("folder_")) {
    return String(course).slice("folder_".length).trim();
  }
  const envFolderId = course === "11_pcm"
    ? env.DRIVE_CLASS_11_FOLDER_ID
    : env.DRIVE_CLASS_12_FOLDER_ID;
  const fallbackId = course === "11_pcm"
    ? "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv"
    : "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";

  const candidateId = envFolderId || fallbackId;
  const keyword = course === "11_pcm" ? "CLASS 11" : "CLASS 12";

  try {
    const test = await driveQuery(`'${candidateId}' in parents and trashed = false`, accessToken, "", subrequestCounter);
    if (Array.isArray(test.files) && test.files.length > 0) {
      return candidateId;
    }
  } catch {
    // Fall through to auto-discovery
  }

  const folderQ = "mimeType = 'application/vnd.google-apps.folder' and trashed = false";
  const folderRes = await driveQuery(folderQ, accessToken, "", subrequestCounter);
  const folders = folderRes.files || [];

  const direct = folders.find((f) => f.name.toUpperCase().includes(keyword));
  if (direct) return direct.id;

  const pirated = folders.find((f) => f.name.toUpperCase() === "PIRATED");
  if (pirated) {
    const children = await listAllChildren(pirated.id, accessToken, subrequestCounter);
    const child = children.find(
      (f) => f.mimeType === "application/vnd.google-apps.folder" && f.name.toUpperCase().includes(keyword)
    );
    if (child) return child.id;
  }

  return candidateId;
}

function encodeCursor(state) {
  return base64UrlEncodeString(JSON.stringify(state));
}

function decodeCursor(cursor) {
  return JSON.parse(base64UrlDecodeString(cursor));
}

export async function onRequest(context) {
  const { request, env } = context;
  const verBlock = checkMinApkVersion(request, env);
  if (verBlock) return verBlock;
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const creds = getServiceAccount(env);
  if (!creds) {
    return jsonResponse(
      { error: "Google Service Account credentials missing in Cloudflare Pages environment variables." },
      503
    );
  }

  let body = {};
  try { body = await request.json(); } catch {}
  const { course, folderId, courseName: customCourseName, cursor } = body || {};
  if (!course) {
    return jsonResponse({ error: "Course parameter required" }, 400);
  }

  const courseName = String(customCourseName || "").trim()
    || (course === "11_pcm" ? "Class 11 PCM" : course === "12_pcm" ? "Class 12 PCM" : course);
  const startedAt = Date.now();
  const subrequestCounter = { count: 1 }; // Reserve 1 for OAuth token exchange

  try {
    const accessToken = await getGoogleAccessToken(creds, ["https://www.googleapis.com/auth/drive.readonly"]);
    const records = [];
    let state;

    if (!cursor) {
      const rootFolderId = folderId ? String(folderId).trim() : await resolveCourseFolderId(course, accessToken, env, subrequestCounter);
      records.push({
        driveFileId: rootFolderId,
        name: courseName,
        itemType: "course-root",
        course,
        parentFolderId: env.DRIVE_ROOT_FOLDER_ID || "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu",
        path: ["PIRATED", courseName]
      });
      state = {
        queue: [{ id: rootFolderId, path: [courseName], depth: 0 }],
        scannedTotal: 1
      };
    } else {
      state = decodeCursor(cursor);
    }

    while (state.queue.length > 0) {
      if (subrequestCounter.count >= BATCH_MAX_SUBREQUESTS) {
        break;
      }
      const current = state.queue.shift();
      const children = await listAllChildren(current.id, accessToken, subrequestCounter);

      for (const f of children) {
        const isFolder = f.mimeType === "application/vnd.google-apps.folder";
        const isVideo = String(f.mimeType || "").toLowerCase().startsWith("video/")
          || /\.(mp4|mkv|webm|mov|avi)$/i.test(f.name);
        const isPdf = String(f.mimeType || "").toLowerCase() === "application/pdf"
          || /\.pdf$/i.test(f.name);

        records.push({
          driveFileId: f.id,
          name: f.name,
          itemType: isFolder ? "folder" : "file",
          mimeType: f.mimeType,
          resourceType: isVideo ? "video" : isPdf ? "pdf" : "file",
          size: Number(f.size || 0),
          durationSeconds: Number(f.videoMediaMetadata?.durationMillis) > 0 ? Math.round(Number(f.videoMediaMetadata.durationMillis) / 1000) : 0,
          parentFolderId: current.id,
          path: [...current.path, f.name],
          course,
          modifiedTime: f.modifiedTime || null,
          createdTime: f.createdTime || null
        });
        state.scannedTotal += 1;

        if (isFolder && current.depth + 1 < MAX_DEPTH) {
          state.queue.push({
            id: f.id,
            path: [...current.path, f.name],
            depth: current.depth + 1
          });
        }
      }

      if (
        Date.now() - startedAt >= BATCH_TIME_BUDGET_MS
        || records.length >= BATCH_MAX_RECORDS
        || subrequestCounter.count >= BATCH_MAX_SUBREQUESTS
      ) {
        break;
      }
    }

    const done = state.queue.length === 0;
    return jsonResponse({
      done,
      nextCursor: done ? null : encodeCursor(state),
      records,
      scannedTotal: state.scannedTotal,
      foldersPending: state.queue.length
    });
  } catch (err) {
    console.error("Google Drive API scan error:", err);
    return jsonResponse(
      { error: `Google Drive API error: ${err.message}. Ensure your PIRATED folder is shared with ${creds.client_email}.` },
      500
    );
  }
}
