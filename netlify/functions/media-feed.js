import crypto from "crypto";

const MAX_CHUNK_BYTES = 4 * 1024 * 1024; // 3 MB raw -> ~4 MB base64 (safely under Netlify 6 MB limit)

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

export function signStreamToken(fileId, exp, secret) {
  return crypto.createHmac("sha256", secret).update(`${fileId}:${exp}`).digest("base64url");
}

function verifyStreamToken(fileId, exp, sig, secret) {
  if (!fileId || !exp || !sig) return false;
  if (Date.now() > Number(exp)) return false;
  const expected = signStreamToken(fileId, exp, secret);
  const sigBuf = Buffer.from(String(sig));
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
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
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const creds = getServiceAccount();
  if (!creds) {
    return { statusCode: 503, body: JSON.stringify({ error: "Google Service Account not configured." }) };
  }

  const params = event.queryStringParameters || {};
  const { fileId, exp, sig } = params;

  if (!fileId) {
    return { statusCode: 400, body: JSON.stringify({ error: "fileId required" }) };
  }

  if (!verifyStreamToken(fileId, exp, sig, creds.private_key)) {
    return { statusCode: 403, body: JSON.stringify({ error: "Invalid or expired stream ticket." }) };
  }

  const rangeHeader = event.headers?.range || event.headers?.Range || "bytes=0-4194303";
  const match = /^bytes=(\d+)-(\d*)$/i.exec(String(rangeHeader).trim());
  const start = match ? Number(match[1]) : 0;
  const requestedEnd = match && match[2] ? Number(match[2]) : start + MAX_CHUNK_BYTES - 1;
  const end = Math.min(requestedEnd, start + MAX_CHUNK_BYTES - 1);

  try {
    const accessToken = await getAccessToken(creds.client_email, creds.private_key);
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true`;
    const res = await fetch(driveUrl, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        range: `bytes=${start}-${end}`
      }
    });

    if (!res.ok && res.status !== 206) {
      const errText = await res.text().catch(() => "");
      return {
        statusCode: res.status,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: `Drive stream failed (${res.status})`, details: errText.slice(0, 200) })
      };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    const contentRange = res.headers.get("content-range") || `bytes ${start}-${start + buf.length - 1}/*`;
    const contentType = res.headers.get("content-type") || "video/mp4";

    return {
      statusCode: res.status === 206 ? 206 : 200,
      isBase64Encoded: true,
      headers: {
        "content-type": contentType,
        "content-range": contentRange,
        "content-length": String(buf.length),
        "accept-ranges": "bytes",
        "cache-control": "no-store"
      },
      body: buf.toString("base64")
    };
  } catch (err) {
    console.error("drive-stream error:", err);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: err.message || "Stream proxy failed." })
    };
  }
}
