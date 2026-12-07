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

async function getAccessToken(clientEmail, privateKey) {
  const jwt = createGoogleJwt(clientEmail, privateKey);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error || "OAuth failed");
  return data.access_token;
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
    try {
      const accessToken = await getAccessToken(creds.client_email, creds.private_key);
      const streamUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true&access_token=${encodeURIComponent(accessToken)}`;
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ok: true,
          url: streamUrl,
          ticketUrl: streamUrl,
          previewUrl,
          downloadUrl,
          fileId,
          expiresAt: Date.now() + 3300 * 1000
        })
      };
    } catch (err) {
      console.warn("OAuth ticket fallback:", err.message);
    }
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
