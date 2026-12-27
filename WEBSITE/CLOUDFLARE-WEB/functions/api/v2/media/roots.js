import {
  getGoogleAccessToken,
  getServiceAccount,
  jsonResponse,
  checkMinApkVersion
} from "../../../../lib/google-auth.js";

const DEFAULT_ROOT_ID = "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu";
const DEFAULT_CLASS_11_ID = "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv";
const DEFAULT_CLASS_12_ID = "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";

export function mapRootFolderToCourseId(folder, env = {}) {
  const id = String(folder?.id || "").trim();
  const upperName = String(folder?.name || "").toUpperCase();
  const c11Id = env.DRIVE_CLASS_11_FOLDER_ID || DEFAULT_CLASS_11_ID;
  const c12Id = env.DRIVE_CLASS_12_FOLDER_ID || DEFAULT_CLASS_12_ID;

  if (id === c11Id || upperName.includes("CLASS 11")) return "11_pcm";
  if (id === c12Id || upperName.includes("CLASS 12")) return "12_pcm";
  return `folder_${id}`;
}

export async function onRequest(context) {
  const { request, env } = context;
  const verBlock = checkMinApkVersion(request, env);
  if (verBlock) return verBlock;
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const creds = getServiceAccount(env);
  if (!creds) {
    return jsonResponse(
      { error: "Google Service Account credentials missing in Cloudflare Pages environment variables." },
      503
    );
  }

  const rootFolderId = env.DRIVE_ROOT_FOLDER_ID || DEFAULT_ROOT_ID;

  try {
    const accessToken = await getGoogleAccessToken(creds, ["https://www.googleapis.com/auth/drive.readonly"]);
    const params = new URLSearchParams({
      q: `'${rootFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "files(id,name,modifiedTime)",
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true"
    });
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      headers: { authorization: `Bearer ${accessToken}` }
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error?.message || `Google Drive API error (${res.status})`);
    }

    const usedKeys = new Set();
    const folders = (data.files || [])
      .map((f) => {
        let courseId = mapRootFolderToCourseId(f, env);
        if (usedKeys.has(courseId)) courseId = `folder_${f.id}`;
        usedKeys.add(courseId);
        return {
          id: courseId,
          driveFolderId: f.id,
          name: f.name,
          modifiedTime: f.modifiedTime || null
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

    return jsonResponse({
      ok: true,
      rootFolderId,
      folders
    });
  } catch (err) {
    console.error("Google Drive folders list error:", err);
    return jsonResponse(
      { error: `Could not list root Drive folders: ${err.message}` },
      500
    );
  }
}
