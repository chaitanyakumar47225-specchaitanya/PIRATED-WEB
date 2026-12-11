import { signStreamToken } from "./drive-stream.js";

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

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const { fileId, mode = "inline" } = body;
  if (!fileId) {
    return { statusCode: 400, body: JSON.stringify({ error: "fileId required" }) };
  }

  const previewUrl = `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
  const downloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;

  const creds = getServiceAccount();
  if (creds) {
    const expiresAt = Date.now() + 3600 * 1000;
    const sig = signStreamToken(fileId, expiresAt, creds.private_key);
    const streamUrl = `/.netlify/functions/drive-stream?fileId=${encodeURIComponent(fileId)}&exp=${expiresAt}&sig=${encodeURIComponent(sig)}`;

    const targetUrl = mode === "download" ? downloadUrl : streamUrl;
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ok: true,
        url: targetUrl,
        ticketUrl: streamUrl,
        previewUrl,
        downloadUrl,
        fileId,
        expiresAt
      })
    };
  }

  const fallbackUrl = mode === "download" ? downloadUrl : previewUrl;
  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ok: true,
      url: fallbackUrl,
      ticketUrl: fallbackUrl,
      previewUrl,
      downloadUrl,
      fileId,
      expiresAt: Date.now() + 3600 * 1000
    })
  };
}
