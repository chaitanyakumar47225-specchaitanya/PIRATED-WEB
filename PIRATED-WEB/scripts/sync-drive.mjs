import crypto from "crypto";
import admin from "firebase-admin";
import fs from "fs";

console.log("=== PIRATED WEB — Direct Drive & Firestore Synchronizer ===");

// 1. Locate service account credentials
let driveCreds = null;
let firebaseCreds = null;

const files = fs.readdirSync(".");
for (const file of files) {
  if (file.endsWith(".json") && file !== "package.json" && file !== "package-lock.json") {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
      if (parsed.private_key && parsed.client_email) {
        if (parsed.client_email.includes("firebase-adminsdk")) {
          firebaseCreds = parsed;
          console.log(`Detected Firebase Admin SDK key: ${file}`);
        } else {
          driveCreds = parsed;
          console.log(`Detected Google Drive Reader key: ${file}`);
        }
      }
    } catch {}
  }
}

if (!driveCreds && process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
  driveCreds = {
    client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    private_key: process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, "\n"),
    project_id: process.env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf"
  };
}

const activeFirebaseCreds = firebaseCreds || driveCreds;
const activeDriveCreds = driveCreds || firebaseCreds;

if (!activeFirebaseCreds || !activeDriveCreds) {
  console.log("\n[SETUP REQUIRED] No service account JSON key found in this directory.");
  console.log("Place your downloaded Google Cloud / Firebase service account JSON file here and re-run.");
  process.exit(1);
}

console.log(`Using Drive Service Account: ${activeDriveCreds.client_email}`);

// 2. Initialize Firebase Admin
admin.initializeApp({
  credential: admin.credential.cert(activeFirebaseCreds),
  projectId: activeFirebaseCreds.project_id || "awesome-f9dcf"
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
  const jwt = createGoogleJwt(activeDriveCreds.client_email, activeDriveCreds.private_key);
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

async function driveQuery(q, pageToken = "") {
  const params = new URLSearchParams({
    q,
    fields: "nextPageToken,files(id,name,mimeType,parents,size,modifiedTime,createdTime)",
    pageSize: "1000",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true"
  });
  if (pageToken) params.set("pageToken", pageToken);

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { authorization: `Bearer ${accessToken}` }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Drive API error (${res.status})`);
  return data;
}

async function listFolderChildren(folderId) {
  const all = [];
  let pageToken = "";
  const q = `'${folderId}' in parents and trashed = false`;
  do {
    const data = await driveQuery(q, pageToken);
    if (Array.isArray(data.files)) all.push(...data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all;
}

console.log("\nDiscovering shared folders...");
const folderData = await driveQuery("mimeType = 'application/vnd.google-apps.folder' and trashed = false");
const accessibleFolders = folderData.files || [];

if (!accessibleFolders.length) {
  console.log(`\n❌ No folders are shared with ${activeDriveCreds.client_email}!`);
  console.log("Share your 'PIRATED' folder with that email (Viewer) in Google Drive and re-run.");
  process.exit(1);
}

let piratedFolder = accessibleFolders.find((i) => i.name.toUpperCase() === "PIRATED");
let class11Folder = accessibleFolders.find((i) => i.name.toUpperCase().includes("CLASS 11"));
let class12Folder = accessibleFolders.find((i) => i.name.toUpperCase().includes("CLASS 12"));

if (piratedFolder && (!class11Folder || !class12Folder)) {
  const children = await listFolderChildren(piratedFolder.id);
  for (const c of children) {
    if (c.mimeType === "application/vnd.google-apps.folder") {
      if (c.name.toUpperCase().includes("CLASS 11")) class11Folder = c;
      if (c.name.toUpperCase().includes("CLASS 12")) class12Folder = c;
    }
  }
}

const allRecords = [];

async function crawlRecursive(folderId, course, path, maxDepth = 8) {
  if (maxDepth <= 0) return;
  console.log(`  ↳ Scanning: ${path.join(" / ")}`);
  const items = await listFolderChildren(folderId);
  for (const item of items) {
    const isFolder = item.mimeType === "application/vnd.google-apps.folder";
    const isVideo = String(item.mimeType || "").toLowerCase().startsWith("video/")
      || /\.(mp4|mkv|webm|mov|avi)$/i.test(item.name);
    const isPdf = String(item.mimeType || "").toLowerCase() === "application/pdf"
      || /\.pdf$/i.test(item.name);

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
      await crawlRecursive(item.id, course, [...path, item.name], maxDepth - 1);
    }
  }
}

if (class11Folder) {
  console.log(`\n=== Crawling ${class11Folder.name} (${class11Folder.id}) ===`);
  allRecords.push({
    driveFileId: class11Folder.id,
    name: class11Folder.name,
    itemType: "course-root",
    course: "11_pcm",
    parentFolderId: piratedFolder?.id || "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu",
    path: ["PIRATED", class11Folder.name]
  });
  await crawlRecursive(class11Folder.id, "11_pcm", [class11Folder.name]);
}

if (class12Folder) {
  console.log(`\n=== Crawling ${class12Folder.name} (${class12Folder.id}) ===`);
  allRecords.push({
    driveFileId: class12Folder.id,
    name: class12Folder.name,
    itemType: "course-root",
    course: "12_pcm",
    parentFolderId: piratedFolder?.id || "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu",
    path: ["PIRATED", class12Folder.name]
  });
  await crawlRecursive(class12Folder.id, "12_pcm", [class12Folder.name]);
}

if (!allRecords.length) {
  console.log("\n[!] No course items found. Check Google Drive sharing permissions.");
  process.exit(1);
}

const fileCount = allRecords.filter((r) => r.itemType === "file").length;
const totalBytes = allRecords.reduce((sum, r) => sum + (r.size || 0), 0);
const totalGb = (totalBytes / (1024 ** 3)).toFixed(2);
console.log(`\n✓ Crawled ${allRecords.length} items (${fileCount} files, ${totalGb} GB total).`);

// 4. Write new records first, then remove stale/empty fallback docs
const now = admin.firestore.FieldValue.serverTimestamp();
const nextIds = new Set(allRecords.map((r) => `${r.course}_${r.driveFileId}`));

for (let i = 0; i < allRecords.length; i += 450) {
  const batch = db.batch();
  const chunk = allRecords.slice(i, i + 450);
  chunk.forEach((rec) => {
    const docRef = db.collection("courseContent").doc(`${rec.course}_${rec.driveFileId}`);
    batch.set(docRef, { ...rec, indexedAt: now });
  });
  await batch.commit();
  console.log(`  Saved batch ${Math.floor(i / 450) + 1} (${chunk.length} items)`);
}

// Clean up stale/old empty folder records
const existingSnap = await db.collection("courseContent").get();
const staleDocs = existingSnap.docs.filter((d) => !nextIds.has(d.id));
for (let i = 0; i < staleDocs.length; i += 450) {
  const batch = db.batch();
  staleDocs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
console.log(`  Cleaned up ${staleDocs.length} obsolete/empty records.`);
console.log("\n🎉 SUCCESS! All folders and files are now live in Firestore.");
