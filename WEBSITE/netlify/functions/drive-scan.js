import crypto from "crypto";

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
  const base64Header = Buffer.from(JSON.stringify(header)).toString("base64url");
  const base64Payload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(`${base64Header}.${base64Payload}`);
  return `${base64Header}.${base64Payload}.${sign.sign(privateKey, "base64url")}`;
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

async function listFolderChildren(folderId, accessToken) {
  const query = `'${folderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) {
    console.warn(`Could not list folder ${folderId}:`, data.error?.message);
    return [];
  }
  return data.files || [];
}

async function scanDriveRecursive(folderId, folderName, course, path, accessToken, records, maxDepth = 4) {
  if (maxDepth <= 0) return;
  const files = await listFolderChildren(folderId, accessToken);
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
      await scanDriveRecursive(f.id, f.name, course, [...path, f.name], accessToken, records, maxDepth - 1);
    }
  }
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
        error: "Google Service Account credentials missing in Netlify environment variables. Please ensure GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY are set."
      })
    };
  }

  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch {}
  const { course } = body;
  if (!course) {
    return { statusCode: 400, body: JSON.stringify({ error: "Course parameter required" }) };
  }

  const courseName = course === "11_pcm" ? "Class 11 PCM" : "Class 12 PCM";

  try {
    const accessToken = await getAccessToken(creds.client_email, creds.private_key);
    
    // Check accessible files
    const accessibleUrl = `https://www.googleapis.com/drive/v3/files?q=trashed=false&fields=files(id,name,mimeType)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
    const accRes = await fetch(accessibleUrl, { headers: { authorization: `Bearer ${accessToken}` } });
    const accData = await accRes.json();
    const accessibleItems = accData.files || [];

    let targetFolderId = course === "11_pcm"
      ? (process.env.DRIVE_CLASS_11_FOLDER_ID || "146Q9WQnlbVNlkG1yK37tG7dheABsqrvv")
      : (process.env.DRIVE_CLASS_12_FOLDER_ID || "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx");

    // Dynamic auto-discovery: if accessible files are found, find course folder automatically
    if (accessibleItems.length) {
      const match = accessibleItems.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase().includes(course === "11_pcm" ? "CLASS 11" : "CLASS 12"));
      if (match) {
        targetFolderId = match.id;
      } else {
        const rootMatch = accessibleItems.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase() === "PIRATED");
        if (rootMatch) {
          const children = await listFolderChildren(rootMatch.id, accessToken);
          const childMatch = children.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase().includes(course === "11_pcm" ? "CLASS 11" : "CLASS 12"));
          if (childMatch) targetFolderId = childMatch.id;
        }
      }
    }

    const records = [
      {
        driveFileId: targetFolderId,
        name: courseName,
        itemType: "course-root",
        course: course,
        parentFolderId: process.env.DRIVE_ROOT_FOLDER_ID || "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu",
        path: ["PIRATED", courseName]
      }
    ];

    await scanDriveRecursive(targetFolderId, courseName, course, [courseName], accessToken, records);

    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        done: true,
        nextCursor: null,
        records,
        scannedTotal: records.length,
        foldersPending: 0
      })
    };
  } catch (err) {
    console.error("Google Drive API scan error:", err);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: `Google Drive API error: ${err.message}. Please make sure your PIRATED folder is shared with ${creds.client_email} in Google Drive.`
      })
    };
  }
}
