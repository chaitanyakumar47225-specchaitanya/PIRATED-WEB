const encoder = new TextEncoder();
const decoder = new TextDecoder();

const tokenCache = new Map();
let jwkCache = { keys: null, expiresAt: 0 };

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders
    }
  });
}

export function getServiceAccount(env = {}) {
  if (env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      project_id: env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf",
      client_email: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: String(env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY).replace(/\\n/g, "\n")
    };
  }
  const raw = env.GOOGLE_SERVICE_ACCOUNT_KEY || env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.client_email && parsed.private_key) {
        return {
          project_id: parsed.project_id || env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf",
          client_email: parsed.client_email,
          private_key: String(parsed.private_key).replace(/\\n/g, "\n")
        };
      }
    } catch {}
  }
  return null;
}

export function base64UrlEncodeBytes(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlEncodeString(str) {
  return base64UrlEncodeBytes(encoder.encode(str));
}

export function base64UrlDecodeBytes(b64url) {
  const normalized = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const binary = atob(normalized + "=".repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64UrlDecodeString(b64url) {
  return decoder.decode(base64UrlDecodeBytes(b64url));
}

function pemToArrayBuffer(pem) {
  const body = String(pem)
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function signStreamToken(fileId, exp, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(`${fileId}:${exp}`));
  return base64UrlEncodeBytes(new Uint8Array(sigBuf));
}

export async function verifyStreamToken(fileId, exp, sig, secret) {
  if (!fileId || !exp || !sig) return false;
  if (Date.now() > Number(exp)) return false;
  const expected = await signStreamToken(fileId, exp, secret);
  const a = encoder.encode(String(sig));
  const b = encoder.encode(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function createGoogleJwt(clientEmail, privateKey, scopes) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: clientEmail,
    scope: Array.isArray(scopes) ? scopes.join(" ") : String(scopes),
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now
  };
  const signingInput = `${base64UrlEncodeString(JSON.stringify(header))}.${base64UrlEncodeString(JSON.stringify(payload))}`;
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, encoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
}

export async function getGoogleAccessToken(creds, scopes) {
  const scopeStr = Array.isArray(scopes) ? scopes.join(" ") : String(scopes);
  const cacheKey = `${creds.client_email}::${scopeStr}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }

  const jwt = await createGoogleJwt(creds.client_email, creds.private_key, scopeStr);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Failed to authenticate with Google OAuth2");
  }

  const ttlMs = Math.max(60, Number(data.expires_in || 3600) - 120) * 1000;
  tokenCache.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + ttlMs });
  return data.access_token;
}

async function getFirebaseJwks() {
  if (jwkCache.keys && jwkCache.expiresAt > Date.now()) {
    return jwkCache.keys;
  }
  const res = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys (${res.status})`);
  }
  const data = await res.json();
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwkCache = { keys, expiresAt: Date.now() + 5 * 60_000 };
  return keys;
}

export async function verifyFirebaseIdToken(idToken, projectId = "awesome-f9dcf") {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed ID token");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecodeString(headerB64));
  const payload = JSON.parse(base64UrlDecodeString(payloadB64));

  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported token algorithm");
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error("Token audience mismatch");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error("Token issuer mismatch");
  }
  if (!payload.sub || typeof payload.sub !== "string") {
    throw new Error("Token subject missing");
  }
  if (Number(payload.exp || 0) <= now) {
    throw new Error("Token expired");
  }
  if (Number(payload.iat || 0) > now + 300) {
    throw new Error("Token issued in the future");
  }

  const keys = await getFirebaseJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw new Error("Signing key not found");
  }

  const pubKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    pubKey,
    base64UrlDecodeBytes(sigB64),
    encoder.encode(`${headerB64}.${payloadB64}`)
  );
  if (!valid) {
    throw new Error("Invalid token signature");
  }

  return { uid: payload.sub, email: payload.email || "", ...payload };
}

export function checkMinApkVersion(request, env) {
  const platform = (request?.headers?.get?.("x-app-platform") || "").toLowerCase();
  if (platform !== "android") return null;
  const minVer = Number(env?.MIN_APK_VERSION || 10);
  const clientVer = Number(request?.headers?.get?.("x-app-version") || 0);
  if (!Number.isFinite(clientVer) || clientVer < minVer) {
    return jsonResponse(
      {
        error: "Your PIRATED WEB APK is outdated. Please update to the latest version at https://pirated.silent-key.in/PIRATED.apk",
        code: "APK_UPDATE_REQUIRED",
        minVersionCode: minVer
      },
      426
    );
  }
  return null;
}
