import crypto from "crypto";
import admin from "firebase-admin";
import fs from "fs";

console.log("=== PIRATED WEB — Direct Drive & Firestore Synchronizer ===");

// 1. Get credentials
let creds = null;

// Check environment variables first
if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
  creds = {
    client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    private_key: process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, "\n"),
    project_id: process.env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf"
  };
} else if (fs.existsSync("service-account.json")) {
  creds = JSON.parse(fs.readFileSync("service-account.json", "utf-8"));
} else if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  creds = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
} else {
  // Auto-detect any downloaded service account JSON file (e.g. awesome-f9dcf-*.json)
  const files = fs.readdirSync(".");
  for (const file of files) {
    if (file.endsWith(".json") && file !== "package.json") {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
        if (parsed.private_key && parsed.client_email) {
          creds = parsed;
          console.log(`Auto-detected Google Service Account file: ${file}`);
          break;
        }
      } catch {}
    }
  }
}

if (!creds) {
  console.log("\n[SETUP REQUIRED] Please provide your service account credentials.");
  console.log("Option A: Place your service account JSON file in this directory as 'service-account.json'");
  console.log("Option B: Set environment variables GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY");
  console.log("\nMake sure your Google Drive folder is shared with:");
  console.log("👉 pirated-web-drive-reader@awesome-f9dcf.iam.gserviceaccount.com (Viewer)");
  process.exit(1);
}

console.log(`Using Service Account: ${creds.client_email}`);

// 2. Initialize Firebase Admin
admin.initializeApp({
  credential: admin.credential.cert(creds),
  projectId: creds.project_id || "awesome-f9dcf"
});
const db = admin.firestore();

// 3. Authenticate with Google Drive OAuth2
function createGoogleJwt(clientEmail, privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/drive.readonly",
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

async function getAccessToken() {
  const jwt = createGoogleJwt(creds.client_email, creds.private_key);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error);
  return data.access_token;
}

const accessToken = await getAccessToken();
console.log("✓ Authenticated with Google Drive API");

// 4. Recursive Crawl
async function listFolder(folderId) {
  const query = `'${folderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name,mimeType,size,modifiedTime,createdTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Failed to list folder");
  return data.files || [];
}

const allRecords = [];

async function crawl(folderId, folderName, course, path, maxDepth = 4) {
  if (maxDepth <= 0) return;
  console.log(`Scanning: ${path.join(" / ")} ...`);
  const items = await listFolder(folderId);
  for (const item of items) {
    const isFolder = item.mimeType === "application/vnd.google-apps.folder";
    const isVideo = String(item.mimeType || "").toLowerCase().startsWith("video/") || /\\.(mp4|mkv|webm|mov|avi)$/i.test(item.name);
    const isPdf = String(item.mimeType || "").toLowerCase() === "application/pdf" || /\\.pdf$/i.test(item.name);

    allRecords.push({
      driveFileId: item.id,
      name: item.name,
      itemType: isFolder ? "folder" : "file",
      mimeType: item.mimeType,
      resourceType: isVideo ? "video" : isPdf ? "pdf" : "file",
      size: Number(item.size || 0),
      parentFolderId: folderId,
      path: [...path, item.name],
      course,
      modifiedTime: item.modifiedTime || null,
      createdTime: item.createdTime || null
    });

    if (isFolder) {
      await crawl(item.id, item.name, course, [...path, item.name], maxDepth - 1);
    }
  }
}

// Crawl Class 11
const class11Root = "146Q9WQnlbVNlkG1yK37tG7dheABsqrvv";
allRecords.push({
  driveFileId: class11Root,
  name: "Class 11 PCM",
  itemType: "course-root",
  course: "11_pcm",
  parentFolderId: "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu",
  path: ["PIRATED", "Class 11 PCM"]
});
await crawl(class11Root, "Class 11 PCM", "11_pcm", ["Class 11 PCM"]);

// Crawl Class 12
const class12Root = "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx";
allRecords.push({
  driveFileId: class12Root,
  name: "Class 12 PCM",
  itemType: "course-root",
  course: "12_pcm",
  parentFolderId: "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu",
  path: ["PIRATED", "Class 12 PCM"]
});
await crawl(class12Root, "Class 12 PCM", "12_pcm", ["Class 12 PCM"]);

console.log(`\nFound total of ${allRecords.length} items (folders + videos + PDFs).`);
console.log("Writing directly to Firestore 'courseContent' collection...");

// 5. Batch write to Firestore
const now = admin.firestore.FieldValue.serverTimestamp();
for (let i = 0; i < allRecords.length; i += 450) {
  const batch = db.batch();
  const chunk = allRecords.slice(i, i + 450);
  chunk.forEach((rec) => {
    const docRef = db.collection("courseContent").doc(`${rec.course}_${rec.driveFileId}`);
    batch.set(docRef, { ...rec, indexedAt: now });
  });
  await batch.commit();
  console.log(`Saved batch ${Math.floor(i / 450) + 1} (${chunk.length} items)...`);
}

console.log("\n✓ Synchronization complete! All videos and files are now live in Firestore.");
