import crypto from "crypto";

const BATCH_TIME_BUDGET_MS = 5500;
const BATCH_MAX_RECORDS = 400;
const MAX_DEPTH = 8;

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

function createGoogleJwt(clientEmail, privateKey, scopes) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: clientEmail,
    scope: scopes.join(" "),
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now
  };
  const b64H = Buffer.from(JSON.stringify(header)).toString("base64url");
  const b64P = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(`${b64H}.${b64P}`);
  return `${b64H}.${b64P}.${sign.sign(privateKey, "base64url")}`;
}

async function getAccessToken(clientEmail, privateKey) {
  const jwt = createGoogleJwt(clientEmail, privateKey, ["https://www.googleapis.com/auth/drive.readonly"]);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error_description || data.error || "Failed to authenticate with Google OAuth2");
  }
  return data.access_token;
}

async function driveQuery(q, accessToken, pageToken = "") {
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

async function listAllChildren(folderId, accessToken) {
  const all = [];
  let pageToken = "";
  const q = `'${folderId}' in parents and trashed = false`;
  do {
    const data = await driveQuery(q, accessToken, pageToken);
    if (Array.isArray(data.files)) all.push(...data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all;
}

async function resolveCourseFolderId(course, accessToken) {
  if (String(course || "").startsWith("folder_")) {
    return String(course).slice("folder_".length).trim();
  }
  const envFolderId = course === "11_pcm"
    ? process.env.DRIVE_CLASS_11_FOLDER_ID
    : process.env.DRIVE_CLASS_12_FOLDER_ID;
  const fallbackId = course === "11_pcm"
    ? "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv"
    : "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";

  const candidateId = envFolderId || fallbackId;
  const keyword = course === "11_pcm" ? "CLASS 11" : "CLASS 12";

  // Verify candidate ID works; if not, auto-discover shared folders by name
  try {
    const test = await driveQuery(`'${candidateId}' in parents and trashed = false`, accessToken);
    if (Array.isArray(test.files) && test.files.length > 0) {
      return candidateId;
    }
  } catch {
    // Fall through to auto-discovery
  }

  const folderQ = "mimeType = 'application/vnd.google-apps.folder' and trashed = false";
  const folderRes = await driveQuery(folderQ, accessToken);
  const folders = folderRes.files || [];

  const direct = folders.find((f) => f.name.toUpperCase().includes(keyword));
  if (direct) return direct.id;

  const pirated = folders.find((f) => f.name.toUpperCase() === "PIRATED");
  if (pirated) {
    const children = await listAllChildren(pirated.id, accessToken);
    const child = children.find(
      (f) => f.mimeType === "application/vnd.google-apps.folder" && f.name.toUpperCase().includes(keyword)
    );
    if (child) return child.id;
  }

  return candidateId;
}

function encodeCursor(state) {
  return Buffer.from(JSON.stringify(state), "utf-8").toString("base64url");
}

function decodeCursor(cursor) {
  return JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8"));
}

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const creds = getServiceAccount();
  if (!creds) {
    return {
      statusCode: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: "Google Service Account credentials missing in Netlify environment variables."
      })
    };
  }

  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch {}
  const { course, cursor } = body;
  if (!course) {
    return { statusCode: 400, body: JSON.stringify({ error: "Course parameter required" }) };
  }

  const courseName = String(customCourseName || "").trim() || (course === "11_pcm" ? "Class 11 PCM" : course === "12_pcm" ? "Class 12 PCM" : course);
  const startedAt = Date.now();

  try {
    const accessToken = await getAccessToken(creds.client_email, creds.private_key);
    const records = [];
    let state;

    if (!cursor) {
      const rootFolderId = folderId ? String(folderId).trim() : await resolveCourseFolderId(course, accessToken);
      records.push({
        driveFileId: rootFolderId,
        name: courseName,
        itemType: "course-root",
        course,
        parentFolderId: process.env.DRIVE_ROOT_FOLDER_ID || "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu",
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
      const current = state.queue.shift();
      const children = await listAllChildren(current.id, accessToken);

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

      if (Date.now() - startedAt >= BATCH_TIME_BUDGET_MS || records.length >= BATCH_MAX_RECORDS) {
        break;
      }
    }

    const done = state.queue.length === 0;
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        done,
        nextCursor: done ? null : encodeCursor(state),
        records,
        scannedTotal: state.scannedTotal,
        foldersPending: state.queue.length
      })
    };
  } catch (err) {
    console.error("Google Drive API scan error:", err);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: `Google Drive API error: ${err.message}. Ensure your PIRATED folder is shared with ${creds.client_email}.`
      })
    };
  }
}
