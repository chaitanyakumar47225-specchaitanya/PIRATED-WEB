import { getServiceAccount, jsonResponse, checkMinApkVersion, signStreamToken } from "../../../../lib/google-auth.js";

export async function onRequest(context) {
  const { request, env } = context;
  const verBlock = checkMinApkVersion(request, env);
  if (verBlock) return verBlock;
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const { fileId, mode = "inline" } = body || {};
  if (!fileId) {
    return jsonResponse({ error: "fileId required" }, 400);
  }

  const previewUrl = `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;
  const downloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;

  const creds = getServiceAccount(env);
  if (creds) {
    const expiresAt = Date.now() + 3600 * 1000;
    const sig = await signStreamToken(fileId, expiresAt, creds.private_key);
    const streamUrl = `/api/v2/media/feed?fileId=${encodeURIComponent(fileId)}&exp=${expiresAt}&sig=${encodeURIComponent(sig)}`;

    const targetUrl = mode === "download" ? downloadUrl : streamUrl;
    return jsonResponse({
      ok: true,
      url: targetUrl,
      ticketUrl: streamUrl,
      previewUrl,
      downloadUrl,
      fileId,
      expiresAt
    });
  }

  const fallbackUrl = mode === "download" ? downloadUrl : previewUrl;
  return jsonResponse({
    ok: true,
    url: fallbackUrl,
    ticketUrl: fallbackUrl,
    previewUrl,
    downloadUrl,
    fileId,
    expiresAt: Date.now() + 3600 * 1000
  });
}
