import {
  getGoogleAccessToken,
  getServiceAccount,
  jsonResponse,
  verifyStreamToken
} from "../../../lib/google-auth.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const creds = getServiceAccount(env);
  if (!creds) {
    return jsonResponse({ error: "Google Service Account not configured." }, 503);
  }

  const url = new URL(request.url);
  const fileId = url.searchParams.get("fileId");
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");

  if (!fileId) {
    return jsonResponse({ error: "fileId required" }, 400);
  }

  const valid = await verifyStreamToken(fileId, exp, sig, creds.private_key);
  if (!valid) {
    return jsonResponse({ error: "Invalid or expired stream ticket." }, 403);
  }

  const incomingRange = request.headers.get("range");
  const upstreamHeaders = {};
  if (incomingRange && /^bytes=\d*-\d*$/i.test(incomingRange.trim())) {
    upstreamHeaders.range = incomingRange.trim();
  }

  try {
    const accessToken = await getGoogleAccessToken(creds, ["https://www.googleapis.com/auth/drive.readonly"]);
    upstreamHeaders.authorization = `Bearer ${accessToken}`;

    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true`;
    const res = await fetch(driveUrl, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers: upstreamHeaders
    });

    if (!res.ok && res.status !== 206) {
      const errText = await res.text().catch(() => "");
      return jsonResponse(
        { error: `Drive stream failed (${res.status})`, details: errText.slice(0, 200) },
        res.status
      );
    }

    const outHeaders = new Headers();
    outHeaders.set("content-type", res.headers.get("content-type") || "video/mp4");
    outHeaders.set("accept-ranges", "bytes");
    outHeaders.set("cache-control", "no-store");

    const contentRange = res.headers.get("content-range");
    if (contentRange) outHeaders.set("content-range", contentRange);
    const contentLength = res.headers.get("content-length");
    if (contentLength) outHeaders.set("content-length", contentLength);

    // Stream binary directly from Google Drive without Base64 overhead or 6 MB cap
    return new Response(request.method === "HEAD" ? null : res.body, {
      status: res.status === 206 ? 206 : 200,
      headers: outHeaders
    });
  } catch (err) {
    console.error("drive-stream error:", err);
    return jsonResponse({ error: err.message || "Stream proxy failed." }, 500);
  }
}
