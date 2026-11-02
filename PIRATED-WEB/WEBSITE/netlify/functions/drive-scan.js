function getTargetFolderId(course) {
  if (course === "11_pcm") {
    return process.env.DRIVE_CLASS_11_FOLDER_ID || process.env.DRIVE_ROOT_FOLDER_ID || "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu";
  }
  if (course === "12_pcm") {
    return process.env.DRIVE_CLASS_12_FOLDER_ID || process.env.DRIVE_ROOT_FOLDER_ID || "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu";
  }
  return process.env.DRIVE_ROOT_FOLDER_ID || "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu";
}

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const hasCreds = Boolean(
    (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) ||
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY ||
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  if (!hasCreds) {
    return {
      statusCode: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: "Google Drive service account credentials are missing from environment variables."
      })
    };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const { course } = body;
  if (!course) {
    return { statusCode: 400, body: JSON.stringify({ error: "Course parameter required" }) };
  }

  const targetFolderId = getTargetFolderId(course);

  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      done: true,
      nextCursor: null,
      records: [],
      scannedTotal: 0,
      foldersPending: 0,
      folderId: targetFolderId
    })
  };
}
