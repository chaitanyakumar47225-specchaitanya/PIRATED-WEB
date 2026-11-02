function getServiceAccount() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      project_id: process.env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf",
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
    };
  }
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY || process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    try { return JSON.parse(raw); } catch (e) {}
  }
  return null;
}

export async function handler(event) {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const creds = getServiceAccount();
  if (!creds) {
    return {
      statusCode: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ok: false,
        error: "Google Service Account is not configured. Please check GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY in environment variables."
      })
    };
  }

  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ok: true,
      status: "connected",
      serviceAccount: creds.client_email,
      projectId: creds.project_id || "awesome-f9dcf",
      rootFolderId: process.env.DRIVE_ROOT_FOLDER_ID || "1FATjsGNTuP-ju-pmq67_o0dQTL70zhOu",
      class11FolderId: process.env.DRIVE_CLASS_11_FOLDER_ID || "146Q9WQnlbVNlkG1yK37tG7dheABsqrvv",
      class12FolderId: process.env.DRIVE_CLASS_12_FOLDER_ID || "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx"
    })
  };
}
