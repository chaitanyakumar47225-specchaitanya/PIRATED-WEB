import crypto from "crypto";

const DEFAULT_ROOT_ID = "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu";
const DEFAULT_CLASS_11_ID = "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv";
const DEFAULT_CLASS_12_ID = "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";

function getServiceAccount() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, "\n")
    };
  }
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY || process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.client_email && parsed.private_key) {
        return {
          client_email: parsed.client_email,
          private_key: parsed.private_key.replace(/\\n/g, "\n")
        };
      }
    } catch {}
  }
  return null;
}

function base64Url(input) {
  return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now
  }));
  const unsigned = `${header}.${claim}`;
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key);
  const assertion = `${unsigned}.${base64Url(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(data.error_description || "Token request failed");
  return data.access_token;
}

function mapRootFolderToCourseId(folder) {
  const id = String(folder?.id || "").trim();
  const upperName = String(folder?.name || "").toUpperCase();
  const c11Id = process.env.DRIVE_CLASS_11_FOLDER_ID || DEFAULT_CLASS_11_ID;
  const c12Id = process.env.DRIVE_CLASS_12_FOLDER_ID || DEFAULT_CLASS_12_ID;
  if (id === c11Id || upperName.includes("CLASS 11")) return "11_pcm";
  if (id === c12Id || upperName.includes("CLASS 12")) return "12_pcm";
  return `folder_${id}`;
}

export const handler = async (event) => {
  const appPlatform = String(event.headers?.["x-app-platform"] || event.headers?.["X-App-Platform"] || "").toLowerCase();
  if (appPlatform === "android") {
    const minApk = Number(process.env.MIN_APK_VERSION || 11);
    const clientApk = Number(event.headers?.["x-app-version"] || event.headers?.["X-App-Version"] || 0);
    if (!Number.isFinite(clientApk) || clientApk < minApk) {
      return {
        statusCode: 426,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        body: JSON.stringify({
          error: "Your PIRATED WEB APK is outdated. Please update at https://pirated.silent-key.in/PIRATED.apk",
          code: "APK_UPDATE_REQUIRED",
          minVersionCode: minApk
        })
      };
    }
  }

  if (event.httpMethod !== "GET" && event.httpMethod !== "POST") {
    return { statusCode: 405, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "Method not allowed" }) };
  }
  const sa = getServiceAccount();
  if (!sa) {
    return { statusCode: 503, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "Google Drive credentials not configured" }) };
  }
  const rootFolderId = process.env.DRIVE_ROOT_FOLDER_ID || process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || DEFAULT_ROOT_ID;
  try {
    const token = await getAccessToken(sa);
    const params = new URLSearchParams({
      q: `'${rootFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "files(id,name,modifiedTime)",
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true"
    });
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Google Drive API error (${res.status})`);
    const usedKeys = new Set();
    const folders = (data.files || [])
      .map((f) => {
        let courseId = mapRootFolderToCourseId(f);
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
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true, rootFolderId, folders })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: `Could not list root Drive folders: ${err.message}` })
    };
  }
};
