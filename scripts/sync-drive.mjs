import crypto from "crypto";
import admin from "firebase-admin";
import fs from "fs";

console.log("=== PIRATED WEB — Direct Drive & Firestore Synchronizer ===");

// 1. Get credentials
let creds = null;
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
  // Auto-detect any downloaded service account JSON file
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
  console.log("\n[SETUP REQUIRED] No service account key found.");
  console.log("Please place your downloaded service account JSON file in this directory.");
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

// 4. Discover accessible folders
async function listAccessibleFiles() {
  const url = `https://www.googleapis.com/drive/v3/files?q=trashed=false&fields=files(id,name,mimeType,parents,size,modifiedTime,createdTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "Failed to query Google Drive");
  return data.files || [];
}

async function listFolderChildren(folderId) {
  const query = `'${folderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name,mimeType,size,modifiedTime,createdTime)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const data = await res.json();
  if (!res.ok) {
    console.warn(`[Warning] Could not list folder ${folderId}: ${data.error?.message || "Unknown error"}`);
    return [];
  }
  return data.files || [];
}

console.log("\nInspecting folders accessible to this service account...");
const accessibleItems = await listAccessibleFiles();

if (!accessibleItems.length) {
  console.log("\n❌ [ACTION REQUIRED] No folders or files are currently shared with this service account!");
  console.log(`Google Service Account Email: ${creds.client_email}`);
  console.log("\nPlease follow these 3 steps in Google Drive:");
  console.log("1. Go to Google Drive in your browser.");
  console.log("2. Right-click your 'PIRATED' folder (or 'CLASS 11' folder).");
  console.log("3. Click 'Share', paste the email above, select 'Viewer', and click 'Share'.");
  console.log("Once shared, run this script again: node scripts/sync-drive.mjs");
  process.exit(1);
}

console.log(`✓ Found ${accessibleItems.length} accessible items directly shared with the service account:`);
accessibleItems.forEach(item => {
  const type = item.mimeType === "application/vnd.google-apps.folder" ? "DIR" : "FILE";
  console.log(`  [${type}] ${item.name} (ID: ${item.id})`);
});

// Identify root and course folders
let piratedFolder = accessibleItems.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase() === "PIRATED");
let class11Folder = accessibleItems.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase().includes("CLASS 11"));
let class12Folder = accessibleItems.find(i => i.mimeType === "application/vnd.google-apps.folder" && i.name.toUpperCase().includes("CLASS 12"));

if (piratedFolder && (!class11Folder || !class12Folder)) {
  console.log(`\nScanning inside master folder: ${piratedFolder.name} (ID: ${piratedFolder.id})...`);
  const children = await listFolderChildren(piratedFolder.id);
  children.forEach(c => {
    if (c.mimeType === "application/vnd.google-apps.folder") {
      if (c.name.toUpperCase().includes("CLASS 11")) class11Folder = c;
      if (c.name.toUpperCase().includes("CLASS 12")) class12Folder = c;
    }
  });
}

const allRecords = [];

async function crawlRecursive(folderId, folderName, course, path, maxDepth = 4) {
  if (maxDepth <= 0) return;
  console.log(`  ↳ Scanning folder: ${path.join(" / ")}`);
  const items = await listFolderChildren(folderId);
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
      await crawlRecursive(item.id, item.name, course, [...path, item.name], maxDepth - 1);
    }
  }
}

// 5. Crawl Class 11
if (class11Folder) {
  console.log(`\n=== Found Class 11 folder: ${class11Folder.name} (Real ID: ${class11Folder.id}) ===`);
  allRecords.push({
    driveFileId: class11Folder.id,
    name: class11Folder.name,
    itemType: "course-root",
    course: "11_pcm",
    parentFolderId: piratedFolder?.id || "root",
    path: ["PIRATED", class11Folder.name]
  });
  await crawlRecursive(class11Folder.id, class11Folder.name, "11_pcm", [class11Folder.name]);
} else {
  console.log("\n[!] Note: Class 11 folder not found in root. Make sure CLASS 11 is shared.");
}

// 6. Crawl Class 12
if (class12Folder) {
  console.log(`\n=== Found Class 12 folder: ${class12Folder.name} (Real ID: ${class12Folder.id}) ===`);
  allRecords.push({
    driveFileId: class12Folder.id,
    name: class12Folder.name,
    itemType: "course-root",
    course: "12_pcm",
    parentFolderId: piratedFolder?.id || "root",
    path: ["PIRATED", class12Folder.name]
  });
  await crawlRecursive(class12Folder.id, class12Folder.name, "12_pcm", [class12Folder.name]);
}

if (!allRecords.length) {
  console.log("\n[!] No course items found to index. Check folder sharing permissions.");
  process.exit(1);
}

const fileCount = allRecords.filter(r => r.itemType === "file").length;
const folderCount = allRecords.filter(r => r.itemType === "folder" || r.itemType === "course-root").length;

console.log(`\n✓ Total Crawled: ${allRecords.length} items (${fileCount} video/PDF files, ${folderCount} folders).`);
console.log("Writing directly to Firestore 'courseContent' database...");

// 7. Write to Firestore
const now = admin.firestore.FieldValue.serverTimestamp();
for (let i = 0; i < allRecords.length; i += 450) {
  const batch = db.batch();
  const chunk = allRecords.slice(i, i + 450);
  chunk.forEach((rec) => {
    const docRef = db.collection("courseContent").doc(`${rec.course}_${rec.driveFileId}`);
    batch.set(docRef, { ...rec, indexedAt: now });
  });
  await batch.commit();
  console.log(`  Saved batch ${Math.floor(i / 450) + 1} (${chunk.length} items)...`);
}

console.log("\n🎉 SUCCESS! All videos and files are now synchronized into Firestore!");
console.log("You can now refresh your website: https://pirated.silent-key.in/classes.html");
